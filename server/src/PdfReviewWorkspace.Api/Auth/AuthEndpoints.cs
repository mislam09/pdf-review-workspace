using System.Security.Claims;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.Options;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Live;

namespace PdfReviewWorkspace.Api.Auth;

public static class AuthEndpoints
{
    public static void MapAuth(this IEndpointRouteBuilder api)
    {
        var auth = api.MapGroup("/auth").AllowAnonymous();
        auth.MapGet("/antiforgery", GetAntiforgeryToken);
        auth.MapGet("/session", GetSessionAsync);
        auth.MapPost("/register", RegisterAsync).RequireRateLimiting(RateLimits.Auth);
        auth.MapPost("/login", LoginAsync).RequireRateLimiting(RateLimits.Auth);
        auth.MapPost("/logout", LogoutAsync);
    }

    private static AntiforgeryResponse GetAntiforgeryToken(HttpContext context, IAntiforgery antiforgery)
    {
        var tokens = antiforgery.GetAndStoreTokens(context);
        return new AntiforgeryResponse(tokens.RequestToken!, tokens.HeaderName!);
    }

    private static async Task<SessionResponse> GetSessionAsync(ClaimsPrincipal principal, UserManager<AppUser> users, IOptions<LimitsOptions> limits)
    {
        var user = principal.Identity?.IsAuthenticated == true ? await users.GetUserAsync(principal) : null;
        return SessionResponse.For(user, limits.Value);
    }

    private static async Task<SessionResponse> RegisterAsync(RegisterRequest request, AccountService accounts, IOptions<LimitsOptions> limits) =>
        SessionResponse.For(await accounts.RegisterAsync(request), limits.Value);

    private static async Task<IResult> LoginAsync(LoginRequest request, AccountService accounts, IOptions<LimitsOptions> limits)
    {
        var user = await accounts.SignInAsync(request);
        return user is null
            ? InvalidCredentials.ToResult()
            : Results.Ok(SessionResponse.For(user, limits.Value));
    }

    private static async Task<IResult> LogoutAsync(ClaimsPrincipal principal, SignInManager<AppUser> signIn, LiveNotifier live)
    {
        await signIn.SignOutAsync();
        if (principal.FindUserId() is { } userId)
        {
            live.Disconnect(userId);
        }

        return Results.NoContent();
    }

    private static ApiProblem InvalidCredentials { get; } = new(
        "Sign-in failed.",
        StatusCodes.Status401Unauthorized,
        "invalid_credentials",
        "The username or password is not correct, or the account is temporarily locked.");
}
