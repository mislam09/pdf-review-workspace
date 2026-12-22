using Microsoft.EntityFrameworkCore;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Persistence;

namespace PdfReviewWorkspace.Api.Documents;

public sealed record LockedDocument(Document Document, DocumentRole Role);

/// <summary>
/// The single place that decides whether an account may touch a document. Someone who is not a
/// member gets the same answer as for a document that does not exist.
/// </summary>
public sealed class DocumentAccess(AppDbContext db)
{
    public async Task<DocumentRole> RequireMemberAsync(Guid documentId, Guid userId, CancellationToken cancellationToken) =>
        await FindRoleAsync(documentId, userId, cancellationToken)
            ?? throw new ApiException(ApiProblem.DocumentUnavailable);

    public async Task RequireOwnerAsync(Guid documentId, Guid userId, CancellationToken cancellationToken)
    {
        if (await RequireMemberAsync(documentId, userId, cancellationToken) != DocumentRole.Owner)
        {
            throw new ApiException(ApiProblem.NotPermitted);
        }
    }

    /// <summary>
    /// Locks the document row until the current transaction ends and returns it with the caller's
    /// role. Every write to a document, its members or its review data goes through here first, so
    /// a role that was read under the lock cannot change before the write is committed.
    /// </summary>
    public async Task<LockedDocument> LockAsync(Guid documentId, Guid userId, CancellationToken cancellationToken)
    {
        // Checked before waiting as well, so that nobody else can queue for the lock and hold up the members.
        await RequireMemberAsync(documentId, userId, cancellationToken);
        var document = await LockRowAsync(documentId, cancellationToken)
            ?? throw new ApiException(ApiProblem.DocumentUnavailable);
        return new LockedDocument(document, await RequireMemberAsync(documentId, userId, cancellationToken));
    }

    public async Task<Document> LockAsOwnerAsync(Guid documentId, Guid userId, CancellationToken cancellationToken)
    {
        var (document, role) = await LockAsync(documentId, userId, cancellationToken);
        return role == DocumentRole.Owner ? document : throw new ApiException(ApiProblem.NotPermitted);
    }

    /// <summary>Locks the row without looking at membership. Returns null when the document no longer exists.</summary>
    public async Task<Document?> LockRowAsync(Guid documentId, CancellationToken cancellationToken)
    {
        if (db.Database.CurrentTransaction is null)
        {
            throw new InvalidOperationException("A row lock only lasts as long as a transaction, so one has to be open.");
        }

        var rows = await db.Documents
            .FromSql($"SELECT * FROM documents WHERE id = {documentId} FOR UPDATE")
            .ToListAsync(cancellationToken);
        return rows.SingleOrDefault();
    }

    public async Task<DocumentRole?> FindRoleAsync(Guid documentId, Guid userId, CancellationToken cancellationToken)
    {
        var roles = await db.DocumentMembers
            .Where(member => member.DocumentId == documentId && member.UserId == userId)
            .Select(member => member.Role)
            .ToListAsync(cancellationToken);
        return roles.Count == 0 ? null : roles[0];
    }
}
