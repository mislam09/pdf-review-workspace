using System.Data;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Persistence;

namespace PdfReviewWorkspace.Api.Review;

/// <summary>Reads review data. Each response is taken from one point in time, however many tables it comes from.</summary>
public sealed class ReviewQueries(AppDbContext db, DocumentAccess access, DocumentQueries documents)
{
    /// <summary>Everything a client needs to start from scratch, with the sequence to continue from.</summary>
    public async Task<SnapshotResponse> GetSnapshotAsync(Guid documentId, Guid userId, CancellationToken cancellationToken)
    {
        await using var transaction = await BeginConsistentReadAsync(cancellationToken);
        var document = await documents.GetAsync(documentId, userId, cancellationToken);
        var marks = await db.Annotations.AsNoTracking()
            .Where(mark => mark.DocumentId == documentId && !mark.Deleted)
            .OrderBy(mark => mark.CreatedAt).ThenBy(mark => mark.Id)
            .ToListAsync(cancellationToken);
        var replies = await db.Replies.AsNoTracking()
            .Where(reply => reply.DocumentId == documentId && !reply.Deleted)
            .OrderBy(reply => reply.CreatedAt).ThenBy(reply => reply.Id)
            .ToListAsync(cancellationToken);
        var names = await AuthorNames.LoadAsync(
            db, [.. marks.Select(mark => mark.AuthorId), .. replies.Select(reply => reply.AuthorId)], cancellationToken);
        return new SnapshotResponse(document, [.. marks.Select(names.ToDto)], [.. replies.Select(names.ToDto)], document.LatestSequence);
    }

    /// <summary>Changes after a sequence, oldest first.</summary>
    public async Task<ChangesResponse> GetChangesAsync(Guid documentId, Guid userId, long after, int limit, CancellationToken cancellationToken)
    {
        await using var transaction = await BeginConsistentReadAsync(cancellationToken);
        await access.RequireMemberAsync(documentId, userId, cancellationToken);
        var latest = await db.Documents
            .Where(document => document.Id == documentId)
            .Select(document => document.LatestSequence)
            .SingleAsync(cancellationToken);
        if (after > latest)
        {
            // Happens when the server was restored from an older backup than the client has seen.
            throw new ApiException(ApiProblem.Conflict("cursor_ahead", "This client has seen changes the server does not have. Load a fresh snapshot."));
        }

        var records = await db.Changes.AsNoTracking()
            .Where(change => change.DocumentId == documentId && change.Sequence > after)
            .OrderBy(change => change.Sequence)
            .Take(limit)
            .ToListAsync(cancellationToken);
        var entities = records.Select(record => (Record: record, Entity: ReadEntity(record))).ToList();
        var names = await AuthorNames.LoadAsync(db, entities.Select(item => item.Entity.AuthorId), cancellationToken);
        var changes = entities.Select(item =>
        {
            var current = names.ToDto(item.Entity);
            return new ChangeDto(item.Record.Sequence, item.Record.OpId, current.EntityType, current.Annotation, current.Reply, item.Record.At);
        }).ToList();
        return new ChangesResponse(changes, latest, HasMore: records.Count > 0 && records[^1].Sequence < latest);
    }

    /// <summary>All queries in a repeatable-read transaction see the database as it was at the first one.</summary>
    private Task<Microsoft.EntityFrameworkCore.Storage.IDbContextTransaction> BeginConsistentReadAsync(CancellationToken cancellationToken) =>
        db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancellationToken);

    private static IReviewEntity ReadEntity(ChangeRecord record)
    {
        IReviewEntity? entity = record.EntityType == EntityType.Annotation
            ? JsonSerializer.Deserialize<Annotation>(record.State, ApiJson.Options)
            : JsonSerializer.Deserialize<Reply>(record.State, ApiJson.Options);
        return entity ?? throw new InvalidOperationException($"Change {record.Sequence} of document {record.DocumentId} has no state.");
    }
}
