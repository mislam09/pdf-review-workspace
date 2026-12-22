using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using PdfReviewWorkspace.Api.Documents.Inspection;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Persistence;

namespace PdfReviewWorkspace.Api.Documents.Publishing;

public sealed record PublishResult(Guid DocumentId, bool Created);

/// <summary>
/// Turns an upload into a document. The file is received, checked and put in its final place
/// before the database row that makes it visible is committed, so a document never exists without
/// its complete file. A file without a row is possible after a crash and is removed later by
/// <see cref="OrphanFileCleaner"/>.
/// </summary>
public sealed partial class DocumentPublisher(
    AppDbContext db,
    IDbContextFactory<AppDbContext> contexts,
    DocumentStorage storage,
    PdfInspectionRunner inspector,
    IOptions<LimitsOptions> options,
    TimeProvider clock,
    ILogger<DocumentPublisher> logger)
{
    private readonly LimitsOptions limits = options.Value;

    public async Task<PublishResult> PublishAsync(Guid ownerId, PublishForm form, CancellationToken cancellationToken)
    {
        var metadata = form.Metadata;
        if (await FindPublishedAsync(ownerId, metadata, cancellationToken) is null)
        {
            // Repeated under a lock before anything is saved. Asking now spares a pointless transfer.
            await RequireQuotaAsync(ownerId, additionalBytes: 0, cancellationToken);
        }

        using var upload = await storage.ReceiveAsync(form.File, limits.MaxFileBytes, cancellationToken);
        if (upload.Sha256 != metadata.Sha256)
        {
            throw new ApiException(ApiProblem.Unprocessable("checksum_mismatch", "The file that arrived differs from the one that was sent. Try again."));
        }

        // A transfer can take minutes. The document may have been published or deleted meanwhile.
        if (await FindPublishedAsync(ownerId, metadata, cancellationToken) is { } existing)
        {
            return new PublishResult(existing, Created: false);
        }

        var pageBoxes = await InspectAsync(upload, cancellationToken);
        return await SaveAsync(ownerId, metadata, upload, pageBoxes, cancellationToken);
    }

    private async Task<double[]> InspectAsync(TemporaryUpload upload, CancellationToken cancellationToken)
    {
        var inspection = await inspector.InspectAsync(upload.Path, limits.MaxPages, cancellationToken);
        return inspection.Verdict switch
        {
            PdfVerdict.Accepted => inspection.PageBoxes,
            PdfVerdict.Encrypted => throw new ApiException(ApiProblem.Unprocessable("pdf_encrypted", "Password-protected and permission-restricted PDFs are not supported.")),
            PdfVerdict.TooManyPages => throw new ApiException(ApiProblem.Unprocessable("pdf_too_many_pages", $"This server accepts PDFs with up to {limits.MaxPages} pages.")),
            _ => throw new ApiException(ApiProblem.Unprocessable("pdf_invalid", "This file is not a PDF that the server can read.")),
        };
    }

    private async Task<PublishResult> SaveAsync(Guid ownerId, PublishMetadata metadata, TemporaryUpload upload, double[] pageBoxes, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);

        // One publication per account at a time from here on. Without the lock, two uploads could
        // each find room for themselves in the quota, or both miss the other's publish key.
        await LockAccountAsync(db, ownerId, cancellationToken);
        if (await FindPublishedAsync(ownerId, metadata, cancellationToken) is { } existing)
        {
            return new PublishResult(existing, Created: false);
        }

        await RequireQuotaAsync(ownerId, upload.SizeBytes, cancellationToken);

        var now = clock.GetUtcNowInMilliseconds();
        var document = new Document
        {
            Id = Guid.CreateVersion7(),
            OwnerId = ownerId,
            PublishKey = metadata.PublishKey,
            Title = metadata.Title,
            OriginalName = metadata.OriginalName,
            Sha256 = upload.Sha256,
            SizeBytes = upload.SizeBytes,
            PageCount = pageBoxes.Length / 4,
            PageBoxes = pageBoxes,
            CreatedAt = now,
            ModifiedAt = now,
        };
        db.Documents.Add(document);
        db.DocumentMembers.Add(new DocumentMember { DocumentId = document.Id, UserId = ownerId, Role = DocumentRole.Owner, JoinedAt = now });
        await db.SaveChangesAsync(cancellationToken);

        cancellationToken.ThrowIfCancellationRequested();
        storage.Keep(upload, document.Id);
        try
        {
            // Past this point the outcome must be known, so the client going away no longer cancels.
            await transaction.CommitAsync(CancellationToken.None);
        }
        catch
        {
            await DeleteUnlessCommittedAsync(document.Id, ownerId);
            throw;
        }

        LogPublished(document.Id, ownerId, document.PageCount, document.SizeBytes);
        return new PublishResult(document.Id, Created: true);
    }

    private static async Task LockAccountAsync(AppDbContext context, Guid ownerId, CancellationToken cancellationToken) =>
        await context.Database.ExecuteSqlAsync($"SELECT 1 FROM users WHERE id = {ownerId} FOR NO KEY UPDATE", cancellationToken);

    /// <summary>Returns the document this publish key already produced. Throws when it was used for other bytes.</summary>
    private async Task<Guid?> FindPublishedAsync(Guid ownerId, PublishMetadata metadata, CancellationToken cancellationToken)
    {
        var existing = await db.Documents
            .Where(document => document.OwnerId == ownerId && document.PublishKey == metadata.PublishKey)
            .Select(document => new { document.Id, document.Sha256 })
            .SingleOrDefaultAsync(cancellationToken);
        if (existing is not null && existing.Sha256 != metadata.Sha256)
        {
            throw new ApiException(ApiProblem.Conflict("publish_key_mismatch", "This local document was already published with a different file."));
        }

        return existing?.Id;
    }

    private async Task RequireQuotaAsync(Guid ownerId, long additionalBytes, CancellationToken cancellationToken)
    {
        var owned = db.Documents.Where(document => document.OwnerId == ownerId);
        if (await owned.CountAsync(cancellationToken) >= limits.DocumentsPerUser)
        {
            throw new ApiException(ApiProblem.Conflict(
                "quota_documents_exceeded",
                $"You already own {limits.DocumentsPerUser} shared documents, the most this server allows."));
        }

        if (await owned.SumAsync(document => document.SizeBytes, cancellationToken) + additionalBytes > limits.StorageBytesPerUser)
        {
            var limit = (limits.StorageBytesPerUser / (1024.0 * 1024.0)).ToString("0.##", CultureInfo.InvariantCulture);
            throw new ApiException(ApiProblem.Conflict(
                "quota_storage_exceeded",
                $"Publishing this file would exceed your {limit} MiB storage limit on this server."));
        }
    }

    /// <summary>
    /// Undoes the file move after a failed commit. An error during commit does not prove that nothing
    /// was committed: when the connection breaks, the database may carry the commit out regardless,
    /// even a little later. That transaction still holds the account lock, so waiting for the lock
    /// means waiting for its outcome. Only then does the row, or its absence, say what happened.
    /// </summary>
    private async Task DeleteUnlessCommittedAsync(Guid documentId, Guid ownerId)
    {
        try
        {
            await using var fresh = await contexts.CreateDbContextAsync();
            await using var transaction = await fresh.Database.BeginTransactionAsync();
            await LockAccountAsync(fresh, ownerId, CancellationToken.None);
            if (!await fresh.Documents.AnyAsync(document => document.Id == documentId))
            {
                storage.Delete(documentId);
            }
        }
        catch (Exception exception)
        {
            // Whatever went wrong here, the caller has to report the failed commit and not this.
            LogLeftForCleanup(exception, documentId);
        }
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "Document {DocumentId} published by {OwnerId}: {PageCount} pages, {SizeBytes} bytes")]
    private partial void LogPublished(Guid documentId, Guid ownerId, int pageCount, long sizeBytes);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Could not tell whether document {DocumentId} was committed; its file is left for the cleanup job")]
    private partial void LogLeftForCleanup(Exception exception, Guid documentId);
}
