using Microsoft.EntityFrameworkCore;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Live;
using PdfReviewWorkspace.Api.Persistence;

namespace PdfReviewWorkspace.Api.Sharing;

/// <summary>Creates, lists, revokes and redeems invitations.</summary>
public sealed partial class InvitationService(
    AppDbContext db,
    DocumentAccess access,
    DocumentQueries documents,
    LiveNotifier live,
    TimeProvider clock,
    ILogger<InvitationService> logger)
{
    private static readonly TimeSpan Lifetime = TimeSpan.FromDays(7);

    public async Task<InvitationCreatedResponse> CreateAsync(Guid documentId, Guid userId, DocumentRole role, CancellationToken cancellationToken)
    {
        if (role == DocumentRole.Owner)
        {
            throw new ApiException(ApiProblem.Validation("role", "Invite people as reviewer or viewer."));
        }

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var document = await access.LockAsOwnerAsync(documentId, userId, cancellationToken);
        if (document.PublishedAt is null)
        {
            // An invited person would see a document whose marks are still on their way.
            throw new ApiException(ApiProblem.Conflict("publication_incomplete", "The document is still being transferred. Invite people once that has finished."));
        }

        var now = clock.GetUtcNowInMilliseconds();
        var token = InvitationToken.Create();
        var invitation = new Invitation
        {
            Id = Guid.CreateVersion7(),
            DocumentId = documentId,
            Role = role,
            TokenHash = InvitationToken.TryHash(token)!,
            CreatedAt = now,
            ExpiresAt = now + Lifetime,
        };
        db.Invitations.Add(invitation);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(CancellationToken.None);

        LogCreated(invitation.Id, documentId, role);
        return new InvitationCreatedResponse(ToDto(invitation, acceptedByName: null, now), token);
    }

    public async Task<IReadOnlyList<InvitationDto>> ListAsync(Guid documentId, Guid userId, CancellationToken cancellationToken)
    {
        await access.RequireOwnerAsync(documentId, userId, cancellationToken);
        var rows = await (
            from invitation in db.Invitations.AsNoTracking()
            where invitation.DocumentId == documentId
            join user in db.Users on invitation.AcceptedById equals user.Id into acceptedBy
            from user in acceptedBy.DefaultIfEmpty()
            orderby invitation.CreatedAt descending, invitation.Id
            select new { Invitation = invitation, AcceptedByName = user == null ? null : user.DisplayName })
            .ToListAsync(cancellationToken);
        var now = clock.GetUtcNow();
        return [.. rows.Select(row => ToDto(row.Invitation, row.AcceptedByName, now))];
    }

    public async Task RevokeAsync(Guid documentId, Guid invitationId, Guid userId, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await access.LockAsOwnerAsync(documentId, userId, cancellationToken);
        var invitation = await db.Invitations.SingleOrDefaultAsync(
            candidate => candidate.Id == invitationId && candidate.DocumentId == documentId, cancellationToken)
            ?? throw new ApiException(Invalid);
        if (invitation.AcceptedAt is not null)
        {
            throw new ApiException(ApiProblem.Conflict("invitation_not_pending", "This invitation was already used. Remove the member instead."));
        }

        invitation.RevokedAt ??= clock.GetUtcNowInMilliseconds();
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(CancellationToken.None);
        LogRevoked(invitationId, documentId);
    }

    /// <summary>Shows what a link leads to, without using it up.</summary>
    public async Task<InvitationPreviewResponse> PreviewAsync(string token, Guid userId, CancellationToken cancellationToken)
    {
        var invitation = await FindAsync(token, cancellationToken);
        var isMember = await access.FindRoleAsync(invitation.DocumentId, userId, cancellationToken) is not null;
        RequireUsable(invitation, userId, isMember);

        var document = await (
            from candidate in db.Documents
            where candidate.Id == invitation.DocumentId
            join owner in db.Users on candidate.OwnerId equals owner.Id
            select new { candidate.Title, OwnerName = owner.DisplayName })
            .SingleOrDefaultAsync(cancellationToken)
            ?? throw new ApiException(Invalid);
        return new InvitationPreviewResponse(
            isMember ? invitation.DocumentId : null, document.Title, document.OwnerName, invitation.Role, invitation.ExpiresAt, isMember);
    }

    public async Task<InvitationAcceptedResponse> AcceptAsync(string token, Guid userId, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);

        // The token leads to the document, whose lock then puts competing acceptances, revocation
        // and member removal in order. Only the state read under that lock counts.
        var invitation = await FindAsync(token, cancellationToken);
        if (await access.LockRowAsync(invitation.DocumentId, cancellationToken) is null)
        {
            throw new ApiException(Invalid);
        }

        await db.Entry(invitation).ReloadAsync(cancellationToken);
        var isMember = await access.FindRoleAsync(invitation.DocumentId, userId, cancellationToken) is not null;
        RequireUsable(invitation, userId, isMember);
        if (!isMember)
        {
            var now = clock.GetUtcNowInMilliseconds();
            invitation.AcceptedAt = now;
            invitation.AcceptedById = userId;
            db.DocumentMembers.Add(new DocumentMember { DocumentId = invitation.DocumentId, UserId = userId, Role = invitation.Role, JoinedAt = now });
            await db.SaveChangesAsync(cancellationToken);
        }

        await transaction.CommitAsync(CancellationToken.None);
        if (!isMember)
        {
            LogAccepted(invitation.Id, invitation.DocumentId, userId);
            await live.AccessGrantedAsync(invitation.DocumentId, userId);
        }

        return new InvitationAcceptedResponse(await documents.GetAsync(invitation.DocumentId, userId, cancellationToken), isMember);
    }

    private async Task<Invitation> FindAsync(string token, CancellationToken cancellationToken)
    {
        var hash = InvitationToken.TryHash(token) ?? throw new ApiException(Invalid);
        return await db.Invitations.SingleOrDefaultAsync(invitation => invitation.TokenHash == hash, cancellationToken)
            ?? throw new ApiException(Invalid);
    }

    /// <summary>
    /// Throws unless the link can still be opened by this user. A used link keeps working for the
    /// person who used it, as long as they are a member, because people do click links twice.
    /// </summary>
    private void RequireUsable(Invitation invitation, Guid userId, bool isMember)
    {
        switch (invitation.GetStatus(clock.GetUtcNow()))
        {
            case InvitationStatus.Pending:
            case InvitationStatus.Accepted when invitation.AcceptedById == userId && isMember:
                return;
            case InvitationStatus.Accepted:
                throw new ApiException(ApiProblem.Gone("invitation_used", "This invitation was already used. Ask the owner for a new one."));
            case InvitationStatus.Revoked:
                throw new ApiException(ApiProblem.Gone("invitation_revoked", "The owner withdrew this invitation."));
            case InvitationStatus.Expired:
                throw new ApiException(ApiProblem.Gone("invitation_expired", "This invitation has expired. Ask the owner for a new one."));
            default:
                throw new InvalidOperationException("Unknown invitation status.");
        }
    }

    private static ApiProblem Invalid { get; } = new(
        "The request could not be completed.",
        StatusCodes.Status404NotFound,
        "invitation_invalid",
        "This invitation does not exist. Check that the link is complete.");

    private static InvitationDto ToDto(Invitation invitation, string? acceptedByName, DateTimeOffset now) => new(
        invitation.Id, invitation.Role, invitation.GetStatus(now), invitation.CreatedAt, invitation.ExpiresAt, acceptedByName);

    [LoggerMessage(Level = LogLevel.Information, Message = "Invitation {InvitationId} to document {DocumentId} created for role {Role}")]
    private partial void LogCreated(Guid invitationId, Guid documentId, DocumentRole role);

    [LoggerMessage(Level = LogLevel.Information, Message = "Invitation {InvitationId} to document {DocumentId} revoked")]
    private partial void LogRevoked(Guid invitationId, Guid documentId);

    [LoggerMessage(Level = LogLevel.Information, Message = "Invitation {InvitationId} to document {DocumentId} accepted by {UserId}")]
    private partial void LogAccepted(Guid invitationId, Guid documentId, Guid userId);
}
