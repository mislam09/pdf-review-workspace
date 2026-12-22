namespace PdfReviewWorkspace.Api.Review;

public enum OperationStatus
{
    Accepted,
    Conflict,
    Rejected,
}

public enum ResultCode
{
    StaleRevision,
    EntityDeleted,
    ParentDeleted,
    ParentNotFound,
    EntityNotFound,
    EntityExists,
    NotPermitted,
    InvalidPayload,
    EntityLimitReached,
    OpIdReused,
}

/// <summary>
/// The remembered outcome of an operation. When a response is lost and the client sends the same
/// operation again, it gets this outcome back and the operation is not applied a second time.
/// </summary>
public sealed class OperationReceipt
{
    public Guid DocumentId { get; init; }

    public Guid OpId { get; init; }

    public Guid ActorId { get; init; }

    /// <summary>SHA-256 of the operation's content, see <see cref="OperationDigest"/>.</summary>
    public required byte[] PayloadDigest { get; init; }

    public OperationStatus Status { get; init; }

    public ResultCode? Code { get; init; }

    public string? Message { get; init; }

    public long? Sequence { get; init; }

    public int? Revision { get; init; }

    public DateTimeOffset CreatedAt { get; init; }
}
