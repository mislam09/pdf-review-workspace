using System.Text.Json.Serialization;

namespace PdfReviewWorkspace.Api.Review;

public enum AnnotationKind
{
    Highlight,
    Area,
    Note,
}

public enum AnnotationColor
{
    Yellow,
    Green,
    Blue,
    Pink,
    Orange,
}

public enum EntityType
{
    Annotation,
    Reply,
}

/// <summary>What marks and replies have in common.</summary>
public interface IReviewEntity
{
    Guid Id { get; }

    Guid AuthorId { get; }

    string Body { get; set; }

    DateTimeOffset UpdatedAt { get; set; }

    /// <summary>Starts at 1 and grows with every change, including deletion.</summary>
    int Revision { get; set; }

    /// <summary>True for a tombstone: the row is kept, its text is not.</summary>
    bool Deleted { get; set; }
}

/// <summary>
/// A mark on a page. Serialized as it is into the change history. A deleted mark stays as a
/// tombstone without its text, so that a late offline edit finds it and cannot bring it back.
/// </summary>
public sealed class Annotation : IReviewEntity
{
    [JsonIgnore]
    public Guid DocumentId { get; init; }

    public Guid Id { get; init; }

    /// <summary>Zero-based.</summary>
    public int PageIndex { get; init; }

    public AnnotationKind Kind { get; init; }

    public required AnnotationGeometry Geometry { get; init; }

    public AnnotationColor Color { get; set; }

    public required string Body { get; set; }

    /// <summary>Text under a highlight when it was created.</summary>
    public string? Quote { get; set; }

    public bool Resolved { get; set; }

    public Guid AuthorId { get; init; }

    public DateTimeOffset CreatedAt { get; init; }

    public DateTimeOffset UpdatedAt { get; set; }

    public int Revision { get; set; }

    public bool Deleted { get; set; }
}

/// <summary>A comment in the thread of a mark.</summary>
public sealed class Reply : IReviewEntity
{
    [JsonIgnore]
    public Guid DocumentId { get; init; }

    public Guid Id { get; init; }

    public Guid AnnotationId { get; init; }

    public required string Body { get; set; }

    public Guid AuthorId { get; init; }

    public DateTimeOffset CreatedAt { get; init; }

    public DateTimeOffset UpdatedAt { get; set; }

    public int Revision { get; set; }

    public bool Deleted { get; set; }
}
