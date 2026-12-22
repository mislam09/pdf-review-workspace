using Microsoft.AspNetCore.Diagnostics;
using Npgsql;

namespace PdfReviewWorkspace.Api.Infrastructure;

/// <summary>Turns exceptions into problem responses. Details of unexpected errors go to the log, never to the client.</summary>
public sealed partial class ProblemExceptionHandler(ILogger<ProblemExceptionHandler> logger) : IExceptionHandler
{
    public async ValueTask<bool> TryHandleAsync(HttpContext httpContext, Exception exception, CancellationToken cancellationToken)
    {
        await ToProblem(exception).WriteAsync(httpContext);
        return true;
    }

    private ApiProblem ToProblem(Exception exception)
    {
        switch (exception)
        {
            case ApiException api:
                return api.Problem;
            case BadHttpRequestException { StatusCode: StatusCodes.Status413PayloadTooLarge }:
                return ApiProblem.TooLarge("payload_too_large", "The request body is larger than this endpoint accepts.");
            case BadHttpRequestException:
                return ApiProblem.BadRequest("validation_failed", "The request is not in the expected format.");
        }

        if (IsDatabaseUnavailable(exception))
        {
            LogDatabaseUnavailable(exception);
            return ApiProblem.TemporarilyUnavailable;
        }

        LogUnexpected(exception);
        return ApiProblem.Internal;
    }

    private static bool IsDatabaseUnavailable(Exception? exception)
    {
        for (; exception is not null; exception = exception.InnerException)
        {
            if (exception is NpgsqlException { IsTransient: true })
            {
                return true;
            }
        }

        return false;
    }

    [LoggerMessage(Level = LogLevel.Error, Message = "Unhandled error while processing a request")]
    private partial void LogUnexpected(Exception exception);

    [LoggerMessage(Level = LogLevel.Error, Message = "The database is unavailable")]
    private partial void LogDatabaseUnavailable(Exception exception);
}
