using Microsoft.EntityFrameworkCore;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Persistence;

namespace PdfReviewWorkspace.Api.Documents;

/// <summary>Reads documents the way one particular member sees them.</summary>
public sealed class DocumentQueries(AppDbContext db)
{
    /// <summary>All documents the user owns or was invited to, most recently changed first.</summary>
    public async Task<IReadOnlyList<DocumentDto>> ListAsync(Guid userId, CancellationToken cancellationToken)
    {
        var documents = await SeenBy(userId, db.Documents).ToListAsync(cancellationToken);
        return [.. documents.OrderByDescending(document => document.ModifiedAt).ThenBy(document => document.Id)];
    }

    public async Task<DocumentDto> GetAsync(Guid documentId, Guid userId, CancellationToken cancellationToken) =>
        await SeenBy(userId, db.Documents.Where(document => document.Id == documentId)).SingleOrDefaultAsync(cancellationToken)
            ?? throw new ApiException(ApiProblem.DocumentUnavailable);

    private IQueryable<DocumentDto> SeenBy(Guid userId, IQueryable<Document> documents) =>
        from member in db.DocumentMembers
        where member.UserId == userId
        join document in documents on member.DocumentId equals document.Id
        join owner in db.Users on document.OwnerId equals owner.Id
        select new DocumentDto(
            document.Id,
            document.Title,
            document.OriginalName,
            document.Sha256,
            document.SizeBytes,
            document.PageCount,
            document.OwnerId,
            owner.DisplayName,
            member.Role,
            document.CreatedAt,
            document.ModifiedAt,
            document.PublishedAt,
            // The key identifies a document on the owner's own device and means nothing to anyone else.
            document.OwnerId == userId ? (Guid?)document.PublishKey : null,
            document.LatestSequence,
            db.Annotations.Count(mark => mark.DocumentId == document.Id && !mark.Deleted && !mark.Resolved),
            db.Annotations.Count(mark => mark.DocumentId == document.Id && !mark.Deleted && mark.Resolved));
}
