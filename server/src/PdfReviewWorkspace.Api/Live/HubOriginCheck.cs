using Microsoft.Extensions.Options;
using PdfReviewWorkspace.Api.Infrastructure;

namespace PdfReviewWorkspace.Api.Live;

/// <summary>
/// Refuses live connections opened by pages of other sites. Browsers apply neither the same-origin
/// policy nor CORS to WebSockets, so without this check another site could connect with the
/// visitor's cookie. Browsers always send Origin on such requests; clients that omit it are not
/// browsers and carry no one else's cookies.
/// </summary>
public static class HubOriginCheck
{
    public static IApplicationBuilder UseHubOriginCheck(this IApplicationBuilder app)
    {
        var hosting = app.ApplicationServices.GetRequiredService<IOptions<HostingOptions>>().Value;
        return app.Use(async (context, next) =>
        {
            if (context.Request.Path.StartsWithSegments("/hubs") && !IsAllowed(context.Request, hosting.AllowedOrigins))
            {
                await OriginNotAllowed.WriteAsync(context);
                return;
            }

            await next(context);
        });
    }

    private static bool IsAllowed(HttpRequest request, string[] allowedOrigins)
    {
        string? origin = request.Headers.Origin;
        return string.IsNullOrEmpty(origin)
            || string.Equals(origin, $"{request.Scheme}://{request.Host}", StringComparison.OrdinalIgnoreCase)
            || allowedOrigins.Contains(origin, StringComparer.OrdinalIgnoreCase);
    }

    private static ApiProblem OriginNotAllowed { get; } = new(
        "The request could not be completed.",
        StatusCodes.Status403Forbidden,
        "origin_not_allowed",
        "Live updates are only available to pages served by this application.");
}
