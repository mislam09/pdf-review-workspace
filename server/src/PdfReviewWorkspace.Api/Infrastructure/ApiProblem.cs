using System.Text.Json.Serialization;

namespace PdfReviewWorkspace.Api.Infrastructure;

/// <summary>Problem details (RFC 9457) with a stable machine-readable <c>code</c> that clients branch on.</summary>
public sealed record ApiProblem(
    string Title,
    int Status,
    string Code,
    string? Detail,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    IReadOnlyDictionary<string, string[]>? Errors = null)
{
    private const string DefaultTitle = "The request could not be completed.";

    public static ApiProblem NotAuthenticated { get; } =
        new(DefaultTitle, StatusCodes.Status401Unauthorized, "not_authenticated", "Sign in to continue.");

    public static ApiProblem NotPermitted { get; } =
        new(DefaultTitle, StatusCodes.Status403Forbidden, "not_permitted", "Your role on this document does not allow this.");

    public static ApiProblem ReadOnlyRole { get; } =
        new(DefaultTitle, StatusCodes.Status403Forbidden, "read_only_role", "Viewers can read and export this document but not change its review marks.");

    /// <summary>One answer for "does not exist" and "you are not a member", so IDs cannot be probed.</summary>
    public static ApiProblem DocumentUnavailable { get; } =
        new(DefaultTitle, StatusCodes.Status404NotFound, "document_unavailable", "This document does not exist or is not shared with you.");

    public static ApiProblem NotFound { get; } =
        new(DefaultTitle, StatusCodes.Status404NotFound, "not_found", "There is nothing at this address.");

    public static ApiProblem MethodNotAllowed { get; } =
        new(DefaultTitle, StatusCodes.Status405MethodNotAllowed, "method_not_allowed", "This address does not support the request method.");

    public static ApiProblem UnsupportedMediaType { get; } =
        new(DefaultTitle, StatusCodes.Status415UnsupportedMediaType, "unsupported_media_type", "This address does not accept the content type of the request.");

    public static ApiProblem PayloadTooLarge { get; } =
        TooLarge("payload_too_large", "The request body is larger than this address accepts.");

    public static ApiProblem CsrfInvalid { get; } =
        new(DefaultTitle, StatusCodes.Status400BadRequest, "csrf_invalid", "The request token is missing or out of date. Fetch a new one and try again.");

    public static ApiProblem RateLimited { get; } =
        new(DefaultTitle, StatusCodes.Status429TooManyRequests, "rate_limited", "Too many requests in a short time. Wait a moment and try again.");

    public static ApiProblem Internal { get; } =
        new(DefaultTitle, StatusCodes.Status500InternalServerError, "internal_error", "Something went wrong on the server. If you were changing something, check whether it was saved.");

    public static ApiProblem TemporarilyUnavailable { get; } =
        new(DefaultTitle, StatusCodes.Status503ServiceUnavailable, "temporarily_unavailable", "The server cannot reach its database right now. Try again shortly.");

    public static ApiProblem BadRequest(string code, string detail) =>
        new(DefaultTitle, StatusCodes.Status400BadRequest, code, detail);

    public static ApiProblem Conflict(string code, string detail) =>
        new(DefaultTitle, StatusCodes.Status409Conflict, code, detail);

    public static ApiProblem Gone(string code, string detail) =>
        new(DefaultTitle, StatusCodes.Status410Gone, code, detail);

    public static ApiProblem TooLarge(string code, string detail) =>
        new(DefaultTitle, StatusCodes.Status413PayloadTooLarge, code, detail);

    public static ApiProblem Unprocessable(string code, string detail) =>
        new(DefaultTitle, StatusCodes.Status422UnprocessableEntity, code, detail);

    public static ApiProblem Validation(IReadOnlyDictionary<string, string[]> errors) =>
        new("Some fields need attention.", StatusCodes.Status400BadRequest, "validation_failed", null, errors);

    public static ApiProblem Validation(string field, string message) =>
        Validation(new Dictionary<string, string[]> { [field] = [message] });

    /// <summary>For errors that the framework reports with nothing but a status code.</summary>
    public static ApiProblem ForStatus(int status) => status switch
    {
        StatusCodes.Status404NotFound => NotFound,
        StatusCodes.Status405MethodNotAllowed => MethodNotAllowed,
        StatusCodes.Status413PayloadTooLarge => PayloadTooLarge,
        StatusCodes.Status415UnsupportedMediaType => UnsupportedMediaType,
        >= 500 => Internal with { Status = status },
        _ => BadRequest("validation_failed", "The request is not in the expected format.") with { Status = status },
    };

    public IResult ToResult() =>
        Results.Json(this, ApiJson.Options, "application/problem+json", Status);

    public Task WriteAsync(HttpContext context) => ToResult().ExecuteAsync(context);
}

/// <summary>Ends the current request with <see cref="Problem"/>. Open transactions roll back as the exception unwinds.</summary>
public sealed class ApiException(ApiProblem problem) : Exception(problem.Code)
{
    public ApiProblem Problem { get; } = problem;
}
