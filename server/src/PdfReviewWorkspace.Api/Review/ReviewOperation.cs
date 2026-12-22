namespace PdfReviewWorkspace.Api.Review;

/// <summary>
/// A well-formed request to change one mark or reply. It never says who is asking or when;
/// the server takes the actor from the session and the time from its own clock.
/// </summary>
/// <param name="EntityId">The mark or reply to create or change.</param>
/// <param name="ExpectedRevision">Revision the author was looking at; 0 when creating.</param>
public abstract record ReviewOperation(Guid EntityId, int ExpectedRevision);

public sealed record CreateAnnotation(
    Guid EntityId,
    AnnotationGeometry Geometry,
    int PageIndex,
    AnnotationColor Color,
    string Body,
    string? Quote) : ReviewOperation(EntityId, 0);

public sealed record UpdateAnnotation(Guid EntityId, int ExpectedRevision, AnnotationColor Color, string Body) : ReviewOperation(EntityId, ExpectedRevision);

public sealed record SetAnnotationResolved(Guid EntityId, int ExpectedRevision, bool Resolved) : ReviewOperation(EntityId, ExpectedRevision);

public sealed record DeleteAnnotation(Guid EntityId, int ExpectedRevision) : ReviewOperation(EntityId, ExpectedRevision);

public sealed record CreateReply(Guid EntityId, Guid AnnotationId, string Body) : ReviewOperation(EntityId, 0);

public sealed record UpdateReply(Guid EntityId, int ExpectedRevision, string Body) : ReviewOperation(EntityId, ExpectedRevision);

public sealed record DeleteReply(Guid EntityId, int ExpectedRevision) : ReviewOperation(EntityId, ExpectedRevision);
