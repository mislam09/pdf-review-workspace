using System.Text.Json;
using PdfReviewWorkspace.Api.Documents;

namespace PdfReviewWorkspace.Api.Review;

public sealed record AnnotationDto(
    Guid Id,
    int PageIndex,
    AnnotationColor Color,
    string Body,
    string? Quote,
    bool Resolved,
    Guid AuthorId,
    string AuthorName,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    int Revision,
    bool Deleted,
    AnnotationKind Kind,
    AnnotationGeometry Geometry)
{
    public static AnnotationDto From(Annotation mark, string authorName) => new(
        mark.Id,
        mark.PageIndex,
        mark.Color,
        mark.Body,
        mark.Quote,
        mark.Resolved,
        mark.AuthorId,
        authorName,
        mark.CreatedAt,
        mark.UpdatedAt,
        mark.Revision,
        mark.Deleted,
        mark.Kind,
        mark.Geometry);
}

public sealed record ReplyDto(
    Guid Id,
    Guid AnnotationId,
    string Body,
    Guid AuthorId,
    string AuthorName,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    int Revision,
    bool Deleted)
{
    public static ReplyDto From(Reply reply, string authorName) => new(
        reply.Id,
        reply.AnnotationId,
        reply.Body,
        reply.AuthorId,
        authorName,
        reply.CreatedAt,
        reply.UpdatedAt,
        reply.Revision,
        reply.Deleted);
}

public sealed record SnapshotResponse(
    DocumentDto Document,
    IReadOnlyList<AnnotationDto> Annotations,
    IReadOnlyList<ReplyDto> Replies,
    long Sequence);

/// <summary>Exactly one of <see cref="Annotation"/> and <see cref="Reply"/> is set, as named by <see cref="EntityType"/>.</summary>
public sealed record ChangeDto(
    long Sequence,
    Guid OpId,
    EntityType EntityType,
    AnnotationDto? Annotation,
    ReplyDto? Reply,
    DateTimeOffset At);

public sealed record ChangesResponse(IReadOnlyList<ChangeDto> Changes, long LatestSequence, bool HasMore);

/// <summary>An operation as sent. The payload stays raw JSON until <see cref="OperationParser"/> knows from the type what it should contain.</summary>
public sealed record OperationRequest(Guid OpId, Guid EntityId, int ExpectedRevision, string Type, JsonElement Payload);

public sealed record OperationsRequest(IReadOnlyList<OperationRequest> Operations);

public sealed record CurrentEntityDto(EntityType EntityType, AnnotationDto? Annotation, ReplyDto? Reply);

public sealed record OperationResultDto(
    Guid OpId,
    OperationStatus Status,
    long? Sequence,
    int? Revision,
    ResultCode? Code,
    string? Message,
    CurrentEntityDto? Current,
    bool Replayed);

public sealed record OperationsResponse(IReadOnlyList<OperationResultDto> Results, long LatestSequence);
