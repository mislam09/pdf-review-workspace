using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Tests.Support;

namespace PdfReviewWorkspace.Tests.Unit;

public sealed class ProblemExceptionHandlerTests
{
    [Fact]
    public async Task BusyServerSaysWhenToTryAgain()
    {
        var response = await HandleAsync(new ApiException(ApiProblem.RateLimited));

        Assert.Equal((429, "10"), (response.StatusCode, response.Headers.RetryAfter.ToString()));
    }

    [Fact]
    public async Task UnexpectedErrorKeepsItsDetailsToTheLog()
    {
        using var log = new TestLog();

        var response = await HandleAsync(new InvalidOperationException("internal detail"), log);

        response.Body.Position = 0;
        var body = await new StreamReader(response.Body).ReadToEndAsync(TestContext.Current.CancellationToken);
        Assert.Equal(500, response.StatusCode);
        Assert.DoesNotContain("internal detail", body, StringComparison.Ordinal);
        Assert.Contains(log.Lines, line => line.Contains("internal detail", StringComparison.Ordinal));
    }

    private static async Task<HttpResponse> HandleAsync(Exception exception, TestLog? log = null)
    {
        var logging = new ServiceCollection().AddLogging(builder =>
        {
            if (log is not null)
            {
                builder.AddProvider(log);
            }
        }).BuildServiceProvider();
        var context = new DefaultHttpContext { RequestServices = logging };
        context.Response.Body = new MemoryStream();
        var handler = new ProblemExceptionHandler(logging.GetRequiredService<ILogger<ProblemExceptionHandler>>());
        Assert.True(await handler.TryHandleAsync(context, exception, TestContext.Current.CancellationToken));
        return context.Response;
    }
}
