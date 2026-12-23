using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using PdfReviewWorkspace.Api.Auth;
using PdfReviewWorkspace.Api.Infrastructure;

namespace PdfReviewWorkspace.Api.Review;

public static class ReviewEndpoints
{
    private const int DefaultPageSize = 200;
    private const int MaxPageSize = 500;

    /// <summary>A full batch of the longest allowed comments and highlights in a non-Latin script comes to roughly 8 MB.</summary>
    private const int MaxBatchBytes = 16 * 1024 * 1024;

    public static void MapReview(this IEndpointRouteBuilder api)
    {
        var document = api.MapGroup("/documents/{documentId:guid}");
        document.MapGet("/snapshot", GetSnapshotAsync).RequireRateLimiting(RateLimits.Reads);
        document.MapGet("/changes", GetChangesAsync).RequireRateLimiting(RateLimits.Reads);
        document.MapPost("/operations", ApplyOperationsAsync)
            .RequireRateLimiting(RateLimits.Operations)
            .WithMetadata(new RequestSizeLimitAttribute(MaxBatchBytes));
    }

    private static Task<SnapshotResponse> GetSnapshotAsync(Guid documentId, ClaimsPrincipal user, ReviewQueries queries, CancellationToken cancellationToken) =>
        queries.GetSnapshotAsync(documentId, user.GetUserId(), cancellationToken);

    private static Task<ChangesResponse> GetChangesAsync(
        Guid documentId, ClaimsPrincipal user, ReviewQueries queries, CancellationToken cancellationToken, long after = 0, int limit = DefaultPageSize)
    {
        if (after < 0)
        {
            throw new ApiException(ApiProblem.Validation("after", "Use 0 or the last sequence you have applied."));
        }

        if (limit is < 1 or > MaxPageSize)
        {
            throw new ApiException(ApiProblem.Validation("limit", $"Use 1 to {MaxPageSize}."));
        }

        return queries.GetChangesAsync(documentId, user.GetUserId(), after, limit, cancellationToken);
    }

    private static async Task<OperationsResponse> ApplyOperationsAsync(
        Guid documentId, HttpRequest request, ClaimsPrincipal user, OperationProcessor processor, CancellationToken cancellationToken)
    {
        var batch = await ReadBatchAsync(request, cancellationToken);
        return await processor.ApplyAsync(documentId, user.GetUserId(), batch.Operations, cancellationToken);
    }

    /// <summary>Reads the body here instead of through parameter binding, because this endpoint has its own code for a malformed body.</summary>
    private static async Task<OperationsRequest> ReadBatchAsync(HttpRequest request, CancellationToken cancellationToken)
    {
        try
        {
            // The serializer checks every property for null but not the elements of a list.
            if (request.HasJsonContentType()
                && await request.ReadFromJsonAsync<OperationsRequest>(cancellationToken) is { } batch
                && !batch.Operations.Contains(null!))
            {
                return batch;
            }
        }
        catch (JsonException)
        {
            // Reported below, together with a missing body.
        }

        throw new ApiException(ApiProblem.BadRequest("invalid_batch", "The body is not a list of operations with valid IDs. Nothing was applied."));
    }
}
