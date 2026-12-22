using Microsoft.EntityFrameworkCore;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Live;
using PdfReviewWorkspace.Api.Persistence;

namespace PdfReviewWorkspace.Api.Sharing;

/// <summary>Lists the members of a document and takes access away again.</summary>
public sealed partial class MemberService(AppDbContext db, DocumentAccess access, LiveNotifier live, ILogger<MemberService> logger)
{
    public async Task<IReadOnlyList<MemberDto>> ListAsync(Guid documentId, Guid userId, CancellationToken cancellationToken)
    {
        await access.RequireMemberAsync(documentId, userId, cancellationToken);
        return await (
            from member in db.DocumentMembers
            where member.DocumentId == documentId
            join user in db.Users on member.UserId equals user.Id
            orderby member.JoinedAt, user.UserName
            select new MemberDto(user.Id, user.UserName!, user.DisplayName, member.Role, member.JoinedAt))
            .ToListAsync(cancellationToken);
    }

    /// <summary>Removes a member. Marks they made stay. Removing someone who is not a member succeeds, so a retry is harmless.</summary>
    public async Task RemoveAsync(Guid documentId, Guid memberId, Guid userId, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var document = await access.LockAsOwnerAsync(documentId, userId, cancellationToken);
        if (memberId == document.OwnerId)
        {
            throw new ApiException(ApiProblem.Conflict("cannot_remove_owner", "The owner cannot be removed. Delete the document instead."));
        }

        var removed = await db.DocumentMembers
            .Where(member => member.DocumentId == documentId && member.UserId == memberId)
            .ExecuteDeleteAsync(cancellationToken);
        await transaction.CommitAsync(CancellationToken.None);

        if (removed == 0)
        {
            // A notification would tell a stranger's devices the ID of a document they have nothing to do with.
            return;
        }

        LogRemoved(memberId, documentId);
        await live.AccessRevokedAsync(documentId, memberId);
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "Member {MemberId} removed from document {DocumentId}")]
    private partial void LogRemoved(Guid memberId, Guid documentId);
}
