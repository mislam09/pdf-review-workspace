using Microsoft.AspNetCore.Diagnostics;
using Npgsql;

namespace PdfReviewWorkspace.Api.Infrastructure;

/// <summary>Turns exceptions into problem responses. Details of unexpected errors go to the log, never to the client.</summary>
public sealed partial class ProblemExceptionHandler(ILogger<ProblemExceptionHandler> logger) : IExceptionHandler
{
    private const string BusyRetrySeconds = "10";

    public async ValueTask<bool> TryHandleAsync(HttpContext httpContext, Exception exception, CancellationToken cancellationToken)
    {
        var problem = ToProblem(exception);
        if (problem.Status == StatusCodes.Status429TooManyRequests)
        {
            // Only uploads that found every inspection slot taken end up here. The rate limiter knows its own waiting time.
            httpContext.Response.Headers.RetryAfter = BusyRetrySeconds;
        }

        await problem.WriteAsync(httpContext);
        return true;
    }

    private ApiProblem ToProblem(Exception exception)
    {
        switch (exception)
        {
            case ApiException api:
                return api.Problem;
            case BadHttpRequestException badRequest:
                return ApiProblem.ForStatus(badRequest.StatusCode);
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
