using Microsoft.AspNetCore.Antiforgery;

namespace PdfReviewWorkspace.Api.Infrastructure;

/// <summary>
/// Requires a valid antiforgery token on every state-changing API request. Checking it here
/// rather than per endpoint means a new endpoint is protected without anyone remembering to ask for it.
/// </summary>
public static class AntiforgeryHeader
{
    public const string Name = "X-CSRF-TOKEN";

    public static IServiceCollection AddAntiforgeryHeader(this IServiceCollection services, HostingOptions hosting) =>
        services.AddAntiforgery(options =>
        {
            options.HeaderName = Name;
            // Looking for the token in a form would read a whole PDF upload into memory first.
            options.SuppressReadingTokenFromFormBody = true;
            options.Cookie.Name = "prw_csrf";
            options.Cookie.HttpOnly = true;
            options.Cookie.SameSite = SameSiteMode.Strict;
            options.Cookie.SecurePolicy = hosting.CookieSecurePolicy;
        });

    /// <remarks>
    /// Must run after authorization: tokens are bound to the signed-in user, so once a session has
    /// expired its token is invalid too, and the client needs to see 401 rather than "bad token".
    /// </remarks>
    public static IApplicationBuilder UseAntiforgeryHeader(this IApplicationBuilder app) =>
        app.Use(async (context, next) =>
        {
            if (context.Request.Path.StartsWithSegments("/api") && ChangesState(context.Request.Method))
            {
                var antiforgery = context.RequestServices.GetRequiredService<IAntiforgery>();
                if (!await antiforgery.IsRequestValidAsync(context))
                {
                    await ApiProblem.CsrfInvalid.WriteAsync(context);
                    return;
                }
            }

            await next(context);
        });

    private static bool ChangesState(string method) =>
        !HttpMethods.IsGet(method) && !HttpMethods.IsHead(method) && !HttpMethods.IsOptions(method) && !HttpMethods.IsTrace(method);
}
