using System.Security.Claims;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using Microsoft.Net.Http.Headers;
using PdfReviewWorkspace.Api.Auth;
using PdfReviewWorkspace.Api.Documents.Publishing;
using PdfReviewWorkspace.Api.Infrastructure;

namespace PdfReviewWorkspace.Api.Documents;

public static class DocumentEndpoints
{
    /// <summary>Room for the text fields and multipart framing around the file itself.</summary>
    private const int UploadOverheadBytes = 64 * 1024;

    public static void MapDocuments(this IEndpointRouteBuilder api)
    {
        var limits = api.ServiceProvider.GetRequiredService<IOptions<LimitsOptions>>().Value;
        var documents = api.MapGroup("/documents");
        documents.MapGet("/", ListAsync);
        documents.MapPost("/", PublishAsync)
            .RequireRateLimiting(RateLimits.Uploads)
            .WithMetadata(new RequestSizeLimitAttribute(limits.MaxFileBytes + UploadOverheadBytes));
        documents.MapGet("/{documentId:guid}", GetAsync);
        documents.MapPatch("/{documentId:guid}", RenameAsync);
        documents.MapDelete("/{documentId:guid}", DeleteAsync);
        documents.MapPost("/{documentId:guid}/publish/complete", CompletePublicationAsync);
        documents.MapGet("/{documentId:guid}/file", DownloadAsync).RequireRateLimiting(RateLimits.Reads);
    }

    private static async Task<DocumentListResponse> ListAsync(ClaimsPrincipal user, DocumentQueries queries, CancellationToken cancellationToken) =>
        new(await queries.ListAsync(user.GetUserId(), cancellationToken));

    private static Task<DocumentDto> GetAsync(Guid documentId, ClaimsPrincipal user, DocumentQueries queries, CancellationToken cancellationToken) =>
        queries.GetAsync(documentId, user.GetUserId(), cancellationToken);

    private static async Task<IResult> PublishAsync(
        HttpRequest request,
        ClaimsPrincipal user,
        DocumentPublisher publisher,
        DocumentQueries queries,
        IOptions<LimitsOptions> limits,
        CancellationToken cancellationToken)
    {
        if (request.ContentLength > limits.Value.MaxFileBytes + UploadOverheadBytes)
        {
            throw new ApiException(DocumentStorage.FileTooLarge(limits.Value.MaxFileBytes));
        }

        var form = await PublishForm.ReadAsync(request, cancellationToken);
        var result = await publisher.PublishAsync(user.GetUserId(), form, cancellationToken);
        var document = await queries.GetAsync(result.DocumentId, user.GetUserId(), cancellationToken);
        return result.Created ? Results.Created($"/api/documents/{document.Id}", document) : Results.Ok(document);
    }

    private static async Task<DocumentDto> RenameAsync(
        Guid documentId, RenameRequest request, ClaimsPrincipal user, DocumentService service, DocumentQueries queries, CancellationToken cancellationToken)
    {
        await service.RenameAsync(documentId, user.GetUserId(), request.Title, cancellationToken);
        return await queries.GetAsync(documentId, user.GetUserId(), cancellationToken);
    }

    private static async Task<IResult> DeleteAsync(
        Guid documentId, ClaimsPrincipal user, DocumentService service, CancellationToken cancellationToken, bool onlyIfUnpublished = false)
    {
        await service.DeleteAsync(documentId, user.GetUserId(), onlyIfUnpublished, cancellationToken);
        return Results.NoContent();
    }

    private static async Task<DocumentDto> CompletePublicationAsync(
        Guid documentId, ClaimsPrincipal user, DocumentService service, DocumentQueries queries, CancellationToken cancellationToken)
    {
        await service.CompletePublicationAsync(documentId, user.GetUserId(), cancellationToken);
        return await queries.GetAsync(documentId, user.GetUserId(), cancellationToken);
    }

    private static async Task<IResult> DownloadAsync(
        Guid documentId, HttpResponse response, ClaimsPrincipal user, DocumentQueries queries, DocumentStorage storage, CancellationToken cancellationToken)
    {
        var document = await queries.GetAsync(documentId, user.GetUserId(), cancellationToken);
        var file = await OpenFileAsync();

        // SetHttpFileName adds the RFC 5987 form (filename*) that keeps non-ASCII names intact.
        var disposition = new ContentDispositionHeaderValue("attachment");
        disposition.SetHttpFileName(DocumentNames.ToDownloadName(document.OriginalName));
        response.Headers.ContentDisposition = disposition.ToString();
        response.Headers.CacheControl = "private, no-store";
        response.Headers["X-Content-SHA256"] = document.Sha256;
        return Results.Stream(file, "application/pdf");

        async Task<Stream> OpenFileAsync()
        {
            try
            {
                return storage.OpenRead(documentId);
            }
            catch (FileNotFoundException)
            {
                // Usually the owner deleted the document a moment ago, and asking again answers 404.
                // If it is still there, its file really is missing, which is a server error.
                await queries.GetAsync(documentId, user.GetUserId(), cancellationToken);
                throw;
            }
        }
    }
}
