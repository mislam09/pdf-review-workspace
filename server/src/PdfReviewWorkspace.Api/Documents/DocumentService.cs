using Microsoft.EntityFrameworkCore;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Live;
using PdfReviewWorkspace.Api.Persistence;

namespace PdfReviewWorkspace.Api.Documents;

/// <summary>What an owner can do to a document as a whole.</summary>
public sealed partial class DocumentService(
    AppDbContext db,
    DocumentAccess access,
    DocumentStorage storage,
    LiveNotifier live,
    TimeProvider clock,
    ILogger<DocumentService> logger)
{
    public async Task RenameAsync(Guid documentId, Guid userId, string title, CancellationToken cancellationToken)
    {
        var normalized = DocumentNames.NormalizeTitle(title)
            ?? throw new ApiException(ApiProblem.Validation("title", DocumentNames.TitleRule));

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var document = await access.LockAsOwnerAsync(documentId, userId, cancellationToken);
        document.Title = normalized;
        document.ModifiedAt = clock.GetUtcNowInMilliseconds();
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(CancellationToken.None);

        await live.DocumentChangedAsync(documentId, document.LatestSequence);
    }

    /// <summary>Marks the initial transfer as finished, which allows inviting others. Repeating it changes nothing.</summary>
    public async Task CompletePublicationAsync(Guid documentId, Guid userId, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var document = await access.LockAsOwnerAsync(documentId, userId, cancellationToken);
        if (document.PublishedAt is not null)
        {
            return;
        }

        document.PublishedAt = clock.GetUtcNowInMilliseconds();
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(CancellationToken.None);

        await live.DocumentChangedAsync(documentId, document.LatestSequence);
    }

    public async Task DeleteAsync(Guid documentId, Guid userId, bool onlyIfUnpublished, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var document = await access.LockAsOwnerAsync(documentId, userId, cancellationToken);
        if (onlyIfUnpublished && document.PublishedAt is not null)
        {
            throw new ApiException(ApiProblem.Conflict("already_published", "This document is already shared, so it was not removed."));
        }

        var memberIds = await db.DocumentMembers
            .Where(member => member.DocumentId == documentId)
            .Select(member => member.UserId)
            .ToListAsync(cancellationToken);

        // Members, invitations and review data go with it through ON DELETE CASCADE.
        db.Documents.Remove(document);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(CancellationToken.None);

        DeleteFile(documentId);
        LogDeleted(documentId, userId);
        await live.DocumentDeletedAsync(documentId, memberIds);
    }

    /// <summary>The document is already gone for everyone, so a disk error here must not turn into a failed request.</summary>
    private void DeleteFile(Guid documentId)
    {
        try
        {
            storage.Delete(documentId);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            LogFileLeftBehind(exception, documentId);
        }
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "Document {DocumentId} deleted by {UserId}")]
    private partial void LogDeleted(Guid documentId, Guid userId);

    [LoggerMessage(Level = LogLevel.Warning, Message = "The file of deleted document {DocumentId} could not be removed; the cleanup job will retry")]
    private partial void LogFileLeftBehind(Exception exception, Guid documentId);
}
