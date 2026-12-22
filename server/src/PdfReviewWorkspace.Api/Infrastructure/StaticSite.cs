using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.FileProviders;
using Microsoft.Net.Http.Headers;

namespace PdfReviewWorkspace.Api.Infrastructure;

/// <summary>Serves the built client from wwwroot. Without a client build the API still works on its own.</summary>
public static class StaticSite
{
    private const string Revalidate = "no-cache";
    private const string Immutable = "public, max-age=31536000, immutable";

    public static IApplicationBuilder UseStaticSite(this IApplicationBuilder app)
    {
        var contentTypes = new FileExtensionContentTypeProvider();
        contentTypes.Mappings[".mjs"] = "text/javascript";
        contentTypes.Mappings[".wasm"] = "application/wasm";
        contentTypes.Mappings[".webmanifest"] = "application/manifest+json";
        // Character maps, fonts and color profiles that PDF.js fetches as raw bytes.
        contentTypes.Mappings[".bcmap"] = "application/octet-stream";
        contentTypes.Mappings[".pfb"] = "application/octet-stream";
        contentTypes.Mappings[".icc"] = "application/vnd.iccprofile";

        return app.UseStaticFiles(new StaticFileOptions
        {
            ContentTypeProvider = contentTypes,
            OnPrepareResponse = response =>
            {
                // Vite puts a content hash in every name under /assets. All other names stay the same
                // between releases, so browsers have to ask whether they are still current.
                var isHashed = response.Context.Request.Path.StartsWithSegments("/assets");
                response.Context.Response.Headers.CacheControl = isHashed ? Immutable : Revalidate;
            },
        });
    }

    /// <summary>
    /// Answers every request that routing found no endpoint for: page navigations get the client,
    /// the rest is an error. This is not a fallback endpoint, because routing would then also pick it
    /// for API requests with a wrong method or content type and report them as missing addresses.
    /// </summary>
    public static IApplicationBuilder UseUnmatchedRequests(this IApplicationBuilder app)
    {
        var files = app.ApplicationServices.GetRequiredService<IWebHostEnvironment>().WebRootFileProvider;
        return app.Use((context, next) => context.GetEndpoint() switch
        {
            RouteEndpoint => next(context),
            null => Fallback(context, files).ExecuteAsync(context),
            var refusal => RefuseAsync(context, refusal),
        });
    }

    /// <summary>
    /// Routing knows the address but not with this method or content type, and has put an endpoint of
    /// its own in place that sets the status code. Only the problem document is missing.
    /// </summary>
    private static async Task RefuseAsync(HttpContext context, Endpoint refusal)
    {
        await refusal.RequestDelegate!(context);
        var problem = context.Response.StatusCode == StatusCodes.Status405MethodNotAllowed ? ApiProblem.MethodNotAllowed : ApiProblem.UnsupportedMediaType;
        await problem.WriteAsync(context);
    }

    private static IResult Fallback(HttpContext context, IFileProvider files)
    {
        var index = files.GetFileInfo("index.html");
        if (!IsPageNavigation(context.Request) || !index.Exists)
        {
            return ApiProblem.NotFound.ToResult();
        }

        context.Response.Headers.CacheControl = Revalidate;
        return Results.Stream(index.CreateReadStream(), "text/html; charset=utf-8", lastModified: index.LastModified, entityTag: EntityTagOf(index));
    }

    /// <summary>
    /// A missing script or image must stay a 404. Answering it with the page would be cached under
    /// the wrong name and fail later with a confusing syntax error.
    /// </summary>
    private static bool IsPageNavigation(HttpRequest request)
    {
        var isRead = HttpMethods.IsGet(request.Method) || HttpMethods.IsHead(request.Method);
        var isReserved = request.Path.StartsWithSegments("/api")
            || request.Path.StartsWithSegments("/hubs")
            || request.Path.StartsWithSegments("/health")
            || request.Path.StartsWithSegments("/assets");
        return isRead && !isReserved && !Path.HasExtension(request.Path.Value);
    }

    private static EntityTagHeaderValue EntityTagOf(IFileInfo file) =>
        new($"\"{file.LastModified.ToUnixTimeSeconds():x}-{file.Length:x}\"");
}
