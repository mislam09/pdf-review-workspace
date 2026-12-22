using PdfReviewWorkspace.Api.Documents;

namespace PdfReviewWorkspace.Api.Review;

/// <summary>
/// The rules for changing marks and replies: who may do what, and what happens when two people
/// changed the same thing. Works on <see cref="ReviewState"/> only. Loading, saving, locking and
/// numbering are the job of <see cref="OperationProcessor"/>.
/// </summary>
public static class ReviewRules
{
    /// <summary>
    /// Applies one operation or refuses it. The caller has already established that the actor is an
    /// owner or reviewer of the document. State is only modified when the outcome is accepted.
    /// </summary>
    public static OperationOutcome Apply(ReviewState state, Actor actor, ReviewOperation operation, DateTimeOffset now) => operation switch
    {
        CreateAnnotation create => Create(state, actor, create, now),
        UpdateAnnotation update => Change(state.Annotations, update, actor, Permission.Edit, now, mark =>
        {
            mark.Color = update.Color;
            mark.Body = update.Body;
        }),
        SetAnnotationResolved resolve => Change(state.Annotations, resolve, actor, Permission.Resolve, now, mark => mark.Resolved = resolve.Resolved),
        DeleteAnnotation delete => Change(state.Annotations, delete, actor, Permission.Delete, now, mark => DeleteThread(state, mark, now)),
        CreateReply create => Create(state, actor, create, now),
        UpdateReply update => Change(state.Replies, update, actor, Permission.Edit, now, reply => reply.Body = update.Body),
        DeleteReply delete => Change(state.Replies, delete, actor, Permission.Delete, now, reply => Bury(state, reply)),
        _ => throw new ArgumentOutOfRangeException(nameof(operation)),
    };

    private static OperationOutcome Create(ReviewState state, Actor actor, CreateAnnotation create, DateTimeOffset now)
    {
        if (state.IsIdInUse(create.EntityId))
        {
            return IdInUse;
        }

        if (state.IsFull)
        {
            return DocumentFull;
        }

        var mark = new Annotation
        {
            DocumentId = state.DocumentId,
            Id = create.EntityId,
            PageIndex = create.PageIndex,
            Kind = create.Geometry.Kind,
            Geometry = create.Geometry,
            Color = create.Color,
            Body = create.Body,
            Quote = create.Quote,
            AuthorId = actor.UserId,
            CreatedAt = now,
            UpdatedAt = now,
            Revision = 1,
        };
        state.Annotations.Add(mark.Id, mark);
        state.LiveEntityCount++;
        return OperationOutcome.Accepted(mark);
    }

    private static OperationOutcome Create(ReviewState state, Actor actor, CreateReply create, DateTimeOffset now)
    {
        if (state.IsIdInUse(create.EntityId))
        {
            return IdInUse;
        }

        if (!state.Annotations.TryGetValue(create.AnnotationId, out var parent))
        {
            return OperationOutcome.Rejected(ResultCode.ParentNotFound, "The mark this reply belongs to does not exist.");
        }

        if (parent.Deleted)
        {
            return OperationOutcome.Rejected(ResultCode.ParentDeleted, "The mark this reply belongs to was deleted.");
        }

        if (state.IsFull)
        {
            return DocumentFull;
        }

        var reply = new Reply
        {
            DocumentId = state.DocumentId,
            Id = create.EntityId,
            AnnotationId = parent.Id,
            Body = create.Body,
            AuthorId = actor.UserId,
            CreatedAt = now,
            UpdatedAt = now,
            Revision = 1,
        };
        state.Replies.Add(reply.Id, reply);
        state.LiveEntityCount++;
        return OperationOutcome.Accepted(reply);
    }

    /// <summary>
    /// The path every change to something existing takes. Deletion comes before the permission and
    /// revision checks: whatever the client wanted, it first needs to learn that the object is gone,
    /// and an edit based on an older revision must never bring it back.
    /// </summary>
    private static OperationOutcome Change<T>(
        Dictionary<Guid, T> entities, ReviewOperation operation, Actor actor, Permission permission, DateTimeOffset now, Action<T> change)
        where T : class, IReviewEntity
    {
        var noun = typeof(T) == typeof(Annotation) ? "mark" : "reply";
        if (!entities.TryGetValue(operation.EntityId, out var entity))
        {
            return OperationOutcome.Rejected(ResultCode.EntityNotFound, $"This {noun} does not exist.");
        }

        if (entity.Deleted)
        {
            return OperationOutcome.Conflict(ResultCode.EntityDeleted, $"This {noun} was deleted on the server.", entity);
        }

        if (!permission.IsGrantedTo(actor, entity))
        {
            return OperationOutcome.Rejected(ResultCode.NotPermitted, permission.Describe(noun));
        }

        if (entity.Revision != operation.ExpectedRevision)
        {
            return OperationOutcome.Conflict(ResultCode.StaleRevision, $"This {noun} changed on the server after you last loaded it.", entity);
        }

        change(entity);
        Touch(entity, now);
        return OperationOutcome.Accepted(entity);
    }

    /// <summary>
    /// Deletes a mark and its replies. Clients drop the replies when they see the deleted mark, so
    /// those get no change records of their own.
    /// </summary>
    private static void DeleteThread(ReviewState state, Annotation mark, DateTimeOffset now)
    {
        Bury(state, mark);
        mark.Quote = null;
        foreach (var reply in state.Replies.Values.Where(reply => reply.AnnotationId == mark.Id && !reply.Deleted))
        {
            Bury(state, reply);
            Touch(reply, now);
        }
    }

    private static void Bury(ReviewState state, IReviewEntity entity)
    {
        entity.Deleted = true;
        entity.Body = "";
        state.LiveEntityCount--;
    }

    private static void Touch(IReviewEntity entity, DateTimeOffset now)
    {
        entity.Revision++;
        entity.UpdatedAt = now;
    }

    private static OperationOutcome IdInUse { get; } =
        OperationOutcome.Rejected(ResultCode.EntityExists, "Something with this ID already exists in the document.");

    private static OperationOutcome DocumentFull { get; } =
        OperationOutcome.Rejected(ResultCode.EntityLimitReached, "This document has reached the maximum number of marks and replies.");

    /// <summary>Authors decide about their own words. The owner may close or remove other people's marks, but never rewrite them.</summary>
    private sealed record Permission(string Verb, bool IncludesOwner)
    {
        public static Permission Edit { get; } = new("edit", IncludesOwner: false);

        public static Permission Resolve { get; } = new("resolve or reopen", IncludesOwner: true);

        public static Permission Delete { get; } = new("delete", IncludesOwner: true);

        public bool IsGrantedTo(Actor actor, IReviewEntity entity) =>
            entity.AuthorId == actor.UserId || (IncludesOwner && actor.Role == DocumentRole.Owner);

        public string Describe(string noun) =>
            IncludesOwner ? $"Only the author or the document owner can {Verb} this {noun}." : $"Only the author can {Verb} this {noun}.";
    }
}
