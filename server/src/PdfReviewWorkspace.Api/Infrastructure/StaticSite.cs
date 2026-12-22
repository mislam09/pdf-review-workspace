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

    /// <summary>Answers everything no other endpoint matched: page navigations get the client, the rest is a 404.</summary>
    public static void MapStaticSiteFallback(this IEndpointRouteBuilder endpoints)
    {
        var files = endpoints.ServiceProvider.GetRequiredService<IWebHostEnvironment>().WebRootFileProvider;
        endpoints.MapFallback("{**path}", (HttpContext context) => Fallback(context, files)).AllowAnonymous();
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
