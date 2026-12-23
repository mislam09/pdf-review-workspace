namespace PdfReviewWorkspace.Api.Auth;

/// <summary>One browser that is signed in. The row disappears when it signs out.</summary>
public sealed class UserSession
{
    public required Guid Id { get; init; }

    public required Guid UserId { get; init; }

    /// <summary>Correct to within <see cref="UserSessions.UsePrecision"/>, so that not every request has to write.</summary>
    public DateTimeOffset LastUsedAt { get; init; }
}
