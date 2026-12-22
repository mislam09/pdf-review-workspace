namespace PdfReviewWorkspace.Api.Review;

/// <summary>
/// One accepted change. Sequences of a document start at 1 and have no gaps, so a client that has
/// applied everything up to N knows it has missed nothing.
/// </summary>
public sealed class ChangeRecord
{
    public Guid DocumentId { get; init; }

    public long Sequence { get; init; }

    public Guid OpId { get; init; }

    public EntityType EntityType { get; init; }

    public Guid EntityId { get; init; }

    /// <summary>The mark or reply as it was after the change, in JSON.</summary>
    public required string State { get; init; }

    public DateTimeOffset At { get; init; }
}
