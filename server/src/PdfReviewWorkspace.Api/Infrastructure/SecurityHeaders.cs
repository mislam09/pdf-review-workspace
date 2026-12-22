namespace PdfReviewWorkspace.Api.Infrastructure;

/// <summary>Response headers that restrict what a page served by this application may load or do.</summary>
public static class SecurityHeaders
{
    public static IApplicationBuilder UseSecurityHeaders(this IApplicationBuilder app) =>
        app.Use((context, next) =>
        {
            // The exception handler clears headers before writing its response, so they are added at the last moment.
            context.Response.OnStarting(() =>
            {
                Apply(context);
                return Task.CompletedTask;
            });
            return next(context);
        });

    private static void Apply(HttpContext context)
    {
        var headers = context.Response.Headers;
        headers.ContentSecurityPolicy = ContentSecurityPolicy(context.Request);
        headers.XContentTypeOptions = "nosniff";
        headers["Referrer-Policy"] = "no-referrer";
        headers["Permissions-Policy"] = "camera=(), geolocation=(), microphone=(), payment=(), usb=()";
        headers["Cross-Origin-Opener-Policy"] = "same-origin";
        headers["Cross-Origin-Resource-Policy"] = "same-origin";

        if (context.Request.Path.StartsWithSegments("/api") && string.IsNullOrEmpty(headers.CacheControl))
        {
            headers.CacheControl = "no-store";
        }
    }

    private static string ContentSecurityPolicy(HttpRequest request)
    {
        // Browsers disagree on whether 'self' covers WebSockets, so the live connection is named explicitly.
        var liveConnection = $"{(request.IsHttps ? "wss" : "ws")}://{request.Host.ToUriComponent()}";
        return string.Join("; ",
            "default-src 'self'",
            // PDF.js decodes some image formats with WebAssembly modules from this origin.
            "script-src 'self' 'wasm-unsafe-eval'",
            "worker-src 'self' blob:",
            // Scripts may still set element.style, which is how React and the PDF.js text layer position things.
            "style-src 'self'",
            "img-src 'self' blob: data:",
            "font-src 'self' data:",
            $"connect-src 'self' {liveConnection}",
            "object-src 'none'",
            "frame-src 'none'",
            "frame-ancestors 'none'",
            "base-uri 'none'",
            "form-action 'self'");
    }
}
