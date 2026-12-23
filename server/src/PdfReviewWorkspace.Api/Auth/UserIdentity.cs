using System.Security.Claims;

namespace PdfReviewWorkspace.Api.Auth;

public static class UserIdentity
{
    private const string SessionClaim = "session";

    public static Guid? FindUserId(this ClaimsPrincipal user) =>
        Guid.TryParse(user.FindFirstValue(ClaimTypes.NameIdentifier), out var id) ? id : null;

    /// <summary>ID of the signed-in account. Only valid on endpoints that require authorization.</summary>
    public static Guid GetUserId(this ClaimsPrincipal user) =>
        user.FindUserId() ?? throw new InvalidOperationException("The authenticated principal has no user ID.");

    /// <summary>ID of the <see cref="UserSession"/> that a session cookie belongs to.</summary>
    public static Guid? FindSessionId(this ClaimsPrincipal user) =>
        Guid.TryParse(user.FindFirstValue(SessionClaim), out var id) ? id : null;

    public static void SetSessionId(this ClaimsPrincipal user, Guid id) =>
        user.Identities.First().AddClaim(new Claim(SessionClaim, id.ToString()));
}
