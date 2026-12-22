using PdfReviewWorkspace.Api.Documents.Inspection;

namespace PdfReviewWorkspace.Api.Documents;

/// <summary>
/// A review workspace around one immutable PDF. Its row doubles as the lock that puts every
/// change to the document, its members and its review data into a single order.
/// </summary>
public sealed class Document
{
    public Guid Id { get; init; }

    public Guid OwnerId { get; init; }

    /// <summary>The owner's local document ID. Publishing the same one twice yields the same document.</summary>
    public Guid PublishKey { get; init; }

    public required string Title { get; set; }

    public required string OriginalName { get; init; }

    /// <summary>Lowercase hex digest of the stored file.</summary>
    public required string Sha256 { get; init; }

    public long SizeBytes { get; init; }

    public int PageCount { get; init; }

    /// <summary>Visible area of every page in PDF user space: left, bottom, right, top, four numbers per page.</summary>
    public required double[] PageBoxes { get; init; }

    public DateTimeOffset CreatedAt { get; init; }

    /// <summary>Last change to the review data or title.</summary>
    public DateTimeOffset ModifiedAt { get; set; }

    /// <summary>Null until the owner's client has transferred the initial review data.</summary>
    public DateTimeOffset? PublishedAt { get; set; }

    /// <summary>Sequence of the newest accepted change. Only advanced while this row is locked.</summary>
    public long LatestSequence { get; set; }

    public IReadOnlyList<PageBox> GetPageBoxes() => PageBox.FromFlatArray(PageBoxes);
}

/// <summary>One account's access to one document.</summary>
public sealed class DocumentMember
{
    public Guid DocumentId { get; init; }

    public Guid UserId { get; init; }

    public DocumentRole Role { get; init; }

    public DateTimeOffset JoinedAt { get; init; }
}
