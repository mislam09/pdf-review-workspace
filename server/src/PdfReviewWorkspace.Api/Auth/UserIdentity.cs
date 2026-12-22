using System.Security.Claims;

namespace PdfReviewWorkspace.Api.Auth;

public static class UserIdentity
{
    public static Guid? FindUserId(this ClaimsPrincipal user) =>
        Guid.TryParse(user.FindFirstValue(ClaimTypes.NameIdentifier), out var id) ? id : null;

    /// <summary>ID of the signed-in account. Only valid on endpoints that require authorization.</summary>
    public static Guid GetUserId(this ClaimsPrincipal user) =>
        user.FindUserId() ?? throw new InvalidOperationException("The authenticated principal has no user ID.");
}
