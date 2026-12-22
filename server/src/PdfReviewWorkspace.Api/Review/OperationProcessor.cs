using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Live;
using PdfReviewWorkspace.Api.Persistence;

namespace PdfReviewWorkspace.Api.Review;

/// <summary>
/// Applies batches of operations. A batch is one transaction that holds the document's row lock
/// from start to finish, which gives three guarantees: sequences have no gaps or duplicates, the
/// sender's role cannot change half way, and the changed entity, its change record and the receipt
/// are either all stored or none of them is.
/// </summary>
public sealed class OperationProcessor(
    AppDbContext db,
    DocumentAccess access,
    LiveNotifier live,
    IOptions<LimitsOptions> limits,
    TimeProvider clock)
{
    public async Task<OperationsResponse> ApplyAsync(
        Guid documentId, Guid userId, IReadOnlyList<OperationRequest> requests, CancellationToken cancellationToken)
    {
        RequireValidBatch(requests);

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var (document, role) = await access.LockAsync(documentId, userId, cancellationToken);
        if (role == DocumentRole.Viewer)
        {
            throw new ApiException(ApiProblem.ReadOnlyRole);
        }

        var before = document.LatestSequence;
        var results = await ApplyLockedAsync(document, new Actor(userId, role), requests, cancellationToken);
        await transaction.CommitAsync(CancellationToken.None);

        if (document.LatestSequence > before)
        {
            await live.DocumentChangedAsync(documentId, document.LatestSequence);
        }

        return new OperationsResponse(results, document.LatestSequence);
    }

    private void RequireValidBatch(IReadOnlyList<OperationRequest> requests)
    {
        var maximum = limits.Value.MaxOperationsPerBatch;
        if (requests.Count == 0 || requests.Count > maximum)
        {
            throw new ApiException(ApiProblem.BadRequest("invalid_batch", $"Send 1 to {maximum} operations at a time."));
        }

        if (requests.DistinctBy(request => request.OpId).Count() != requests.Count)
        {
            throw new ApiException(ApiProblem.BadRequest("invalid_batch", "Every operation in a batch needs its own opId."));
        }
    }

    private async Task<IReadOnlyList<OperationResultDto>> ApplyLockedAsync(
        Document document, Actor actor, IReadOnlyList<OperationRequest> requests, CancellationToken cancellationToken)
    {
        var pages = document.GetPageBoxes();
        var submitted = requests.Select(request =>
        {
            var (operation, problem) = OperationParser.Parse(request, pages);
            return new Submitted(request.OpId, request.EntityId, OperationDigest.Compute(request), operation, problem);
        }).ToList();

        var receipts = await LoadReceiptsAsync(document.Id, submitted, cancellationToken);
        var state = await LoadStateAsync(document.Id, submitted, cancellationToken);
        var names = await AuthorNames.LoadAsync(
            db,
            [actor.UserId, .. state.Annotations.Values.Select(mark => mark.AuthorId), .. state.Replies.Values.Select(reply => reply.AuthorId)],
            cancellationToken);

        var now = clock.GetUtcNowInMilliseconds();
        var results = new List<OperationResultDto>(submitted.Count);
        var deleted = new List<IReviewEntity>();
        foreach (var item in submitted)
        {
            if (receipts.TryGetValue(item.OpId, out var earlier))
            {
                results.Add(Replay(earlier, item, actor, state, names));
                continue;
            }

            var outcome = item.Operation is null
                ? OperationOutcome.Rejected(ResultCode.InvalidPayload, item.Problem!)
                : ReviewRules.Apply(state, actor, item.Operation, now);
            if (outcome.Status == OperationStatus.Accepted)
            {
                RecordChange(document, item.OpId, outcome.Entity!, now);
                if (outcome.Entity!.Deleted)
                {
                    deleted.Add(outcome.Entity);
                }
            }

            var receipt = CreateReceipt(document, item, actor, outcome, now);
            db.OperationReceipts.Add(receipt);
            results.Add(ToResult(receipt, outcome.Status == OperationStatus.Conflict ? names.ToDto(outcome.Entity!) : null, replayed: false));
        }

        await db.SaveChangesAsync(cancellationToken);
        await BlankHistoryAsync(document.Id, deleted, state, cancellationToken);
        return results;
    }

    private async Task<Dictionary<Guid, OperationReceipt>> LoadReceiptsAsync(Guid documentId, List<Submitted> submitted, CancellationToken cancellationToken)
    {
        var opIds = submitted.Select(item => item.OpId).ToList();
        return await db.OperationReceipts.AsNoTracking()
            .Where(receipt => receipt.DocumentId == documentId && opIds.Contains(receipt.OpId))
            .ToDictionaryAsync(receipt => receipt.OpId, cancellationToken);
    }

    private async Task<ReviewState> LoadStateAsync(Guid documentId, List<Submitted> submitted, CancellationToken cancellationToken)
    {
        var operations = submitted.Select(item => item.Operation).ToList();
        // An ID can belong to either kind, so both tables are asked for all of them.
        var ids = submitted.Select(item => item.EntityId)
            .Concat(operations.OfType<CreateReply>().Select(reply => reply.AnnotationId))
            .Distinct().ToList();
        var deletedMarkIds = operations.OfType<DeleteAnnotation>().Select(delete => delete.EntityId).ToList();

        var marks = await db.Annotations
            .Where(mark => mark.DocumentId == documentId && ids.Contains(mark.Id))
            .ToListAsync(cancellationToken);
        var replies = await db.Replies
            .Where(reply => reply.DocumentId == documentId && (ids.Contains(reply.Id) || deletedMarkIds.Contains(reply.AnnotationId)))
            .ToListAsync(cancellationToken);
        var liveCount = await db.Annotations.CountAsync(mark => mark.DocumentId == documentId && !mark.Deleted, cancellationToken)
            + await db.Replies.CountAsync(reply => reply.DocumentId == documentId && !reply.Deleted, cancellationToken);

        var state = new ReviewState(documentId, liveCount, limits.Value.MaxEntitiesPerDocument);
        marks.ForEach(mark => state.Annotations.Add(mark.Id, mark));
        replies.ForEach(reply => state.Replies.Add(reply.Id, reply));
        return state;
    }

    /// <summary>
    /// Answers an operation ID that was used before. The same request from the same person gets the
    /// original outcome. Anything else means two different changes claim one ID, which only a
    /// faulty client produces.
    /// </summary>
    private static OperationResultDto Replay(OperationReceipt earlier, Submitted item, Actor actor, ReviewState state, AuthorNames names)
    {
        if (earlier.ActorId != actor.UserId || !earlier.PayloadDigest.AsSpan().SequenceEqual(item.Digest))
        {
            return new OperationResultDto(
                item.OpId, OperationStatus.Rejected, null, null, ResultCode.OpIdReused, "This operation ID was already used for a different change.", null, Replayed: false);
        }

        // The server's version may have moved on since the conflict was recorded. Choosing between
        // versions only makes sense with the current one.
        var current = earlier.Status == OperationStatus.Conflict ? names.ToDto(FindEntity(state, item.EntityId)) : null;
        return ToResult(earlier, current, replayed: true);
    }

    private static IReviewEntity FindEntity(ReviewState state, Guid entityId) =>
        state.Annotations.TryGetValue(entityId, out var mark) ? mark : state.Replies[entityId];

    /// <summary>Gives the change the next sequence and keeps a copy of the entity as it is right now.</summary>
    private void RecordChange(Document document, Guid opId, IReviewEntity entity, DateTimeOffset now)
    {
        if (db.Entry(entity).State == EntityState.Detached)
        {
            db.Add(entity);
        }

        document.LatestSequence++;
        document.ModifiedAt = now;
        db.Changes.Add(new ChangeRecord
        {
            DocumentId = document.Id,
            Sequence = document.LatestSequence,
            OpId = opId,
            EntityType = entity is Annotation ? EntityType.Annotation : EntityType.Reply,
            EntityId = entity.Id,
            State = JsonSerializer.Serialize(entity, entity.GetType(), ApiJson.Options),
            At = now,
        });
    }

    private static OperationReceipt CreateReceipt(Document document, Submitted item, Actor actor, OperationOutcome outcome, DateTimeOffset now)
    {
        var isAccepted = outcome.Status == OperationStatus.Accepted;
        return new OperationReceipt
        {
            DocumentId = document.Id,
            OpId = item.OpId,
            ActorId = actor.UserId,
            PayloadDigest = item.Digest,
            Status = outcome.Status,
            Code = outcome.Code,
            Message = outcome.Message,
            Sequence = isAccepted ? document.LatestSequence : null,
            Revision = isAccepted ? outcome.Entity!.Revision : null,
            CreatedAt = now,
        };
    }

    private static OperationResultDto ToResult(OperationReceipt receipt, CurrentEntityDto? current, bool replayed) =>
        new(receipt.OpId, receipt.Status, receipt.Sequence, receipt.Revision, receipt.Code, receipt.Message, current, replayed);

    /// <summary>
    /// Deleting a comment also removes its text from the change history, for the mark itself and
    /// for the replies that went with it. The rows stay, so sequences remain gapless.
    /// </summary>
    private async Task BlankHistoryAsync(Guid documentId, List<IReviewEntity> deleted, ReviewState state, CancellationToken cancellationToken)
    {
        var markIds = deleted.OfType<Annotation>().Select(mark => mark.Id).ToArray();
        var replyIds = deleted.OfType<Reply>().Select(reply => reply.Id)
            .Concat(state.Replies.Values.Where(reply => markIds.Contains(reply.AnnotationId)).Select(reply => reply.Id))
            .Distinct().ToArray();

        if (markIds.Length > 0)
        {
            await db.Database.ExecuteSqlAsync(
                $"""
                UPDATE changes SET state = state || jsonb_build_object('body', '', 'quote', NULL)
                WHERE document_id = {documentId} AND entity_type = 'annotation' AND entity_id = ANY({markIds})
                """,
                cancellationToken);
        }

        if (replyIds.Length > 0)
        {
            await db.Database.ExecuteSqlAsync(
                $"""
                UPDATE changes SET state = state || jsonb_build_object('body', '')
                WHERE document_id = {documentId} AND entity_type = 'reply' AND entity_id = ANY({replyIds})
                """,
                cancellationToken);
        }
    }

    /// <param name="Operation">Null when the request could not be understood; <paramref name="Problem"/> then says why.</param>
    private sealed record Submitted(Guid OpId, Guid EntityId, byte[] Digest, ReviewOperation? Operation, string? Problem);
}
