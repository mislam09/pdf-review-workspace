using System.Net;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using PdfReviewWorkspace.Tests.Support;

namespace PdfReviewWorkspace.Tests.Integration;

/// <summary>Who gets which answer from every endpoint. Each row runs against a fresh document, the owner last.</summary>
public sealed class AccessMatrixTests(TestApp app) : IClassFixture<TestApp>
{
    private const string Document = "/api/documents/{documentId:guid}";
    private const string UnusableToken = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

    /// <summary>Route, request body, then the status for outsider, viewer, reviewer and owner. Anonymous requests always get 401.</summary>
    private static readonly Dictionary<string, (object? Body, int[] Statuses)> Matrix = new()
    {
        ["GET /api/documents/"] = (null, [200, 200, 200, 200]),
        // 400 because the test sends no file. What matters here is that signing in is enough to get that far.
        ["POST /api/documents/"] = (null, [400, 400, 400, 400]),
        [$"GET {Document}"] = (null, [404, 200, 200, 200]),
        [$"PATCH {Document}"] = (new { title = "Renamed" }, [404, 403, 403, 200]),
        [$"DELETE {Document}"] = (null, [404, 403, 403, 204]),
        [$"POST {Document}/publish/complete"] = (null, [404, 403, 403, 200]),
        [$"GET {Document}/file"] = (null, [404, 200, 200, 200]),
        [$"GET {Document}/snapshot"] = (null, [404, 200, 200, 200]),
        [$"GET {Document}/changes"] = (null, [404, 200, 200, 200]),
        [$"POST {Document}/operations"] = (new { operations = new[] { TestOperation.Note() } }, [404, 403, 200, 200]),
        [$"GET {Document}/members"] = (null, [404, 200, 200, 200]),
        [$"DELETE {Document}/members/{{memberId:guid}}"] = (null, [404, 403, 403, 204]),
        [$"GET {Document}/invitations"] = (null, [404, 403, 403, 200]),
        [$"POST {Document}/invitations"] = (new { role = "viewer" }, [404, 403, 403, 201]),
        [$"DELETE {Document}/invitations/{{invitationId:guid}}"] = (null, [404, 403, 403, 204]),
        ["POST /api/invitations/preview"] = (new { token = UnusableToken }, [404, 404, 404, 404]),
        ["POST /api/invitations/accept"] = (new { token = UnusableToken }, [404, 404, 404, 404]),
    };

    public static TheoryData<string> Routes => [.. Matrix.Keys];

    [Fact]
    public void EveryApiEndpointIsInTheMatrix()
    {
        var routes = app.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()
            .Where(endpoint => endpoint.RoutePattern.RawText!.StartsWith("/api/", StringComparison.Ordinal))
            .Select(endpoint => $"{endpoint.Metadata.GetRequiredMetadata<HttpMethodMetadata>().HttpMethods.Single()} {endpoint.RoutePattern.RawText}")
            .ToList();

        string[] publicRoutes =
        [
            "GET /api/auth/antiforgery",
            "GET /api/auth/session",
            "POST /api/auth/register",
            "POST /api/auth/login",
            "POST /api/auth/logout",
        ];
        Assert.Equal(Matrix.Keys.Concat(publicRoutes).Order(), routes.Order());
    }

    [Fact]
    public void HubDemandsASignedInAccountOnItsOwn()
    {
        var endpoints = app.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()
            .Where(endpoint => endpoint.RoutePattern.RawText!.StartsWith("/hubs/", StringComparison.Ordinal))
            .ToList();

        // The fallback policy would protect it too, but one line in AuthSetup should not be all that does.
        Assert.NotEmpty(endpoints);
        Assert.All(endpoints, endpoint => Assert.NotEmpty(endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>()));
    }

    [Theory]
    [MemberData(nameof(Routes))]
    public async Task EndpointAnswersEachRoleAsDocumented(string route)
    {
        var (body, statuses) = Matrix[route];
        var shared = await SharedDocument.CreateAsync(app);
        using var anonymous = app.CreateClient();
        await shared.Owner.InviteAsync(shared.Id, Api.Documents.DocumentRole.Viewer);
        var invitations = await shared.Owner.GetAsync<Api.Sharing.InvitationsResponse>($"/api/documents/{shared.Id}/invitations");
        var pending = invitations.Invitations.Single(invitation => invitation.Status == Api.Sharing.InvitationStatus.Pending);

        var (method, template) = (route.Split(' ')[0], route.Split(' ')[1]);
        var path = template
            .Replace("{documentId:guid}", shared.Id.ToString(), StringComparison.Ordinal)
            .Replace("{memberId:guid}", shared.Viewer.User.Id.ToString(), StringComparison.Ordinal)
            .Replace("{invitationId:guid}", pending.Id.ToString(), StringComparison.Ordinal);

        await SendAsync(anonymous).ShouldBeProblemAsync(401, "not_authenticated");
        ApiClient[] clients = [shared.Outsider, shared.Viewer, shared.Reviewer, shared.Owner];
        foreach (var (client, status) in clients.Zip(statuses))
        {
            Assert.Equal((client.User.DisplayName, (HttpStatusCode)status), (client.User.DisplayName, (await SendAsync(client)).StatusCode));
        }

        Task<HttpResponseMessage> SendAsync(ApiClient client) => client.SendAsync(new HttpMethod(method), path, body);
    }

    [Fact]
    public async Task OutsiderCannotTellAForeignDocumentFromAMissingOne()
    {
        var shared = await SharedDocument.CreateAsync(app);

        var foreign = await shared.Outsider.GetAsync($"/api/documents/{shared.Id}").ShouldBeProblemAsync(404, "document_unavailable");
        var missing = await shared.Outsider.GetAsync($"/api/documents/{Guid.NewGuid()}").ShouldBeProblemAsync(404, "document_unavailable");

        Assert.Equivalent(missing, foreign);
    }

    [Fact]
    public async Task ViewerIsToldThatTheRoleIsReadOnly()
    {
        var shared = await SharedDocument.CreateAsync(app);

        await shared.Viewer.SendOperationsAsync(shared.Id, TestOperation.Note()).ShouldBeProblemAsync(403, "read_only_role");
        await shared.Viewer.SendAsync(HttpMethod.Patch, $"/api/documents/{shared.Id}", new { title = "x" }).ShouldBeProblemAsync(403, "not_permitted");
        Assert.Equal(0, (await shared.Owner.GetSnapshotAsync(shared.Id)).Sequence);
    }
}
