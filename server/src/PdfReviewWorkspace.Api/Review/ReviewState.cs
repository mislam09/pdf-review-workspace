using PdfReviewWorkspace.Api.Documents;

namespace PdfReviewWorkspace.Api.Review;

/// <summary>Who is making a change, as established by the server.</summary>
public sealed record Actor(Guid UserId, DocumentRole Role);

/// <summary>
/// The marks and replies one batch refers to, loaded while the document is locked. The rules read
/// and modify these objects, so each operation in a batch sees the effect of the ones before it.
/// </summary>
public sealed class ReviewState(Guid documentId, int liveEntityCount, int maxEntities)
{
    public Guid DocumentId { get; } = documentId;

    public Dictionary<Guid, Annotation> Annotations { get; } = [];

    /// <summary>Includes every reply of each mark that the batch wants to delete.</summary>
    public Dictionary<Guid, Reply> Replies { get; } = [];

    /// <summary>Marks and replies in the document that are not deleted.</summary>
    public int LiveEntityCount { get; set; } = liveEntityCount;

    public bool IsFull => LiveEntityCount >= maxEntities;

    public bool IsIdInUse(Guid id) => Annotations.ContainsKey(id) || Replies.ContainsKey(id);
}

/// <summary>What became of one operation.</summary>
/// <param name="Entity">The changed entity when accepted, the current one on a conflict, otherwise null.</param>
public sealed record OperationOutcome(OperationStatus Status, ResultCode? Code, string? Message, IReviewEntity? Entity)
{
    public static OperationOutcome Accepted(IReviewEntity entity) => new(OperationStatus.Accepted, null, null, entity);

    public static OperationOutcome Conflict(ResultCode code, string message, IReviewEntity current) =>
        new(OperationStatus.Conflict, code, message, current);

    public static OperationOutcome Rejected(ResultCode code, string message) => new(OperationStatus.Rejected, code, message, null);
}
