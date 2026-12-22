using Microsoft.AspNetCore.Identity;

namespace PdfReviewWorkspace.Api.Auth;

/// <summary>An account on this server. Usernames are compared case-insensitively and stored as typed.</summary>
public sealed class AppUser : IdentityUser<Guid>
{
    public required string DisplayName { get; init; }

    public DateTimeOffset CreatedAt { get; init; }
}
