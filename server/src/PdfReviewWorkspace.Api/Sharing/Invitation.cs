using PdfReviewWorkspace.Api.Documents;

namespace PdfReviewWorkspace.Api.Sharing;

public enum InvitationStatus
{
    Pending,
    Accepted,
    Revoked,
    Expired,
}

/// <summary>A single-use link that makes whoever opens it first a member. The secret itself is not stored.</summary>
public sealed class Invitation
{
    public Guid Id { get; init; }

    public Guid DocumentId { get; init; }

    public DocumentRole Role { get; init; }

    /// <summary>SHA-256 of the token in the link.</summary>
    public required byte[] TokenHash { get; init; }

    public DateTimeOffset CreatedAt { get; init; }

    public DateTimeOffset ExpiresAt { get; init; }

    public DateTimeOffset? RevokedAt { get; set; }

    public DateTimeOffset? AcceptedAt { get; set; }

    public Guid? AcceptedById { get; set; }

    public InvitationStatus GetStatus(DateTimeOffset now) =>
        AcceptedAt is not null ? InvitationStatus.Accepted
        : RevokedAt is not null ? InvitationStatus.Revoked
        : ExpiresAt <= now ? InvitationStatus.Expired
        : InvitationStatus.Pending;
}
