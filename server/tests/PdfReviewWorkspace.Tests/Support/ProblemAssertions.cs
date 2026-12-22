using System.Text.Json;
using PdfReviewWorkspace.Api.Infrastructure;

namespace PdfReviewWorkspace.Tests.Support;

public static class ProblemAssertions
{
    /// <summary>Checks that a response is a problem document with this status and code, and returns it.</summary>
    public static async Task<ApiProblem> ShouldBeProblemAsync(this HttpResponseMessage response, int status, string code)
    {
        var body = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        Assert.True(response.Content.Headers.ContentType?.MediaType == "application/problem+json", $"Expected a problem document, got {(int)response.StatusCode}: {body}");
        var problem = JsonSerializer.Deserialize<ApiProblem>(body, ApiJson.Options)!;
        Assert.Equal((status, code), (problem.Status, problem.Code));
        Assert.Equal(status, (int)response.StatusCode);
        return problem;
    }

    public static async Task<ApiProblem> ShouldBeProblemAsync(this Task<HttpResponseMessage> response, int status, string code) =>
        await (await response).ShouldBeProblemAsync(status, code);
}
