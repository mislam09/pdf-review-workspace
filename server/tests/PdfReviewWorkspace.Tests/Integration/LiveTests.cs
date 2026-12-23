using System.Net;
using System.Net.WebSockets;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Live;
using PdfReviewWorkspace.Tests.Support;
using static PdfReviewWorkspace.Tests.Support.TestOperation;

namespace PdfReviewWorkspace.Tests.Integration;

public sealed class LiveTests(PostgresServer postgres, KestrelTestApp app) : IClassFixture<KestrelTestApp>
{
    [Fact]
    public async Task MembersHearAboutCommittedChanges()
    {
        var shared = await SharedDocument.CreateAsync(app);
        await using var viewer = await LiveClient.ConnectAsync(app, shared.Viewer);
        Assert.True(await viewer.SubscribeAsync(shared.Id));

        await shared.Reviewer.ApplyAsync(shared.Id, Note(), Note());
        await viewer.ReceivesAsync(shared.Id, 2);
        Assert.Equal(2, (await shared.Viewer.GetSnapshotAsync(shared.Id)).Sequence);

        // Refused operations and replays change nothing, so nobody is told. A new title is news without a new sequence.
        await shared.Reviewer.ApplyAsync(shared.Id, Edit(Guid.NewGuid(), 1));
        await shared.Owner.SendAsync(HttpMethod.Patch, $"/api/documents/{shared.Id}", new { title = "New" });
        await Eventually.TrueAsync(() => viewer.DocumentChanges.Count >= 2);
        Assert.Equal([new DocumentChangedMessage(shared.Id, 2), new DocumentChangedMessage(shared.Id, 2)], viewer.DocumentChanges);
    }

    [Fact]
    public async Task OutsidersCannotSubscribe()
    {
        var shared = await SharedDocument.CreateAsync(app);
        var own = await shared.Outsider.PublishAsync();
        await using var outsider = await LiveClient.ConnectAsync(app, shared.Outsider);

        Assert.False(await outsider.SubscribeAsync(shared.Id));
        Assert.False(await outsider.SubscribeAsync(Guid.NewGuid()));
        Assert.True(await outsider.SubscribeAsync(own.Id));
        await shared.Owner.ApplyAsync(shared.Id, Note());
        await shared.Outsider.ApplyAsync(own.Id, Note());

        // Messages arrive in order, so once the second change is here the first one was never sent.
        await outsider.ReceivesAsync(own.Id, 1);
        Assert.Single(outsider.DocumentChanges);
    }

    [Fact]
    public async Task RemovedMemberHearsAboutItAndThenNothingMore()
    {
        var shared = await SharedDocument.CreateAsync(app);
        var own = await shared.Reviewer.PublishAsync();
        await using var removed = await LiveClient.ConnectAsync(app, shared.Reviewer);
        await using var remaining = await LiveClient.ConnectAsync(app, shared.Viewer);
        Assert.True(await removed.SubscribeAsync(shared.Id));
        Assert.True(await removed.SubscribeAsync(own.Id));
        Assert.True(await remaining.SubscribeAsync(shared.Id));

        await shared.Owner.SendAsync(HttpMethod.Delete, $"/api/documents/{shared.Id}/members/{shared.Reviewer.User.Id}");
        await removed.LosesOrGainsAccessAsync(shared.Id);
        await shared.Owner.ApplyAsync(shared.Id, Note());
        await remaining.ReceivesAsync(shared.Id, 1);
        await shared.Reviewer.ApplyAsync(own.Id, Note());
        await removed.ReceivesAsync(own.Id, 1);

        Assert.DoesNotContain(removed.DocumentChanges, message => message.DocumentId == shared.Id);
        Assert.Empty(remaining.AccessChanges);
        Assert.False(await removed.SubscribeAsync(shared.Id));

        await SharedDocument.JoinAsync(shared.Owner, shared.Reviewer, shared.Id, DocumentRole.Viewer);
        await Eventually.TrueAsync(() => removed.AccessChanges.Count(id => id == shared.Id) == 2);
        Assert.True(await removed.SubscribeAsync(shared.Id));
    }

    [Fact]
    public async Task DeletionIsAnnouncedToEveryMember()
    {
        var shared = await SharedDocument.CreateAsync(app);
        await using var reviewer = await LiveClient.ConnectAsync(app, shared.Reviewer);
        await using var viewer = await LiveClient.ConnectAsync(app, shared.Viewer);

        await shared.Owner.SendAsync(HttpMethod.Delete, $"/api/documents/{shared.Id}");

        await reviewer.LosesOrGainsAccessAsync(shared.Id);
        await viewer.LosesOrGainsAccessAsync(shared.Id);
    }

    [Fact]
    public async Task UnsubscribingStopsDelivery()
    {
        using var owner = await app.CreateClient().RegisterAsync();
        var (first, second) = (await owner.PublishAsync(), await owner.PublishAsync());
        await using var live = await LiveClient.ConnectAsync(app, owner);
        Assert.True(await live.SubscribeAsync(first.Id));
        Assert.True(await live.SubscribeAsync(second.Id));

        await live.UnsubscribeAsync(first.Id);
        await owner.ApplyAsync(first.Id, Note());
        await owner.ApplyAsync(second.Id, Note());

        await live.ReceivesAsync(second.Id, 1);
        Assert.Single(live.DocumentChanges);
    }

    [Fact]
    public async Task ConnectingNeedsASession()
    {
        var error = await Assert.ThrowsAsync<HttpRequestException>(() => LiveClient.ConnectAsync(app, session: null));

        Assert.Equal(HttpStatusCode.Unauthorized, error.StatusCode);
    }

    [Fact]
    public async Task SigningOutClosesTheConnection()
    {
        using var client = await app.CreateClient().RegisterAsync();
        using var other = await app.CreateClient().RegisterAsync();
        await using var live = await LiveClient.ConnectAsync(app, client);
        await using var unrelated = await LiveClient.ConnectAsync(app, other);

        await client.SendAsync(HttpMethod.Post, "/api/auth/logout");

        await Eventually.TrueAsync(() => !live.IsConnected);
        Assert.True(unrelated.IsConnected);
    }

    [Fact]
    public async Task CopiedCookieCannotConnectAfterSignOut()
    {
        using var client = await app.CreateClient().RegisterAsync();
        using var thief = app.CreateClient().WithStolenCookiesOf(client);
        await using (var live = await LiveClient.ConnectAsync(app, thief))
        {
            Assert.True(live.IsConnected);
        }

        await client.SendAsync(HttpMethod.Post, "/api/auth/logout");

        var error = await Assert.ThrowsAsync<HttpRequestException>(() => LiveClient.ConnectAsync(app, thief));
        Assert.Equal(HttpStatusCode.Unauthorized, error.StatusCode);
    }

    [Fact]
    public async Task ConnectionThatIsStillBeingSetUpDoesNotOutliveSignOut()
    {
        using var client = await app.CreateClient().RegisterAsync();
        using var thief = app.CreateClient().WithStolenCookiesOf(client);
        using var socket = new ClientWebSocket();
        socket.Options.Cookies = thief.Cookies;
        await socket.ConnectAsync(new UriBuilder(app.BaseAddress) { Scheme = "ws", Path = "/hubs/review" }.Uri, TestContext.Current.CancellationToken);

        // The cookie was accepted, but the server only counts the connection once it has said which protocol it speaks.
        await client.SendAsync(HttpMethod.Post, "/api/auth/logout");
        await socket.SendAsync("{\"protocol\":\"json\",\"version\":1}\u001e"u8.ToArray(), WebSocketMessageType.Text, true, TestContext.Current.CancellationToken);

        await Eventually.TrueAsync(async () =>
        {
            try
            {
                return (await socket.ReceiveAsync(new byte[256], TestContext.Current.CancellationToken)).MessageType == WebSocketMessageType.Close;
            }
            catch (WebSocketException)
            {
                return true;
            }
        });
    }

    [Fact]
    public async Task ConnectionEndsWithTheSession()
    {
        await using var brief = await TestApp.StartAsync(new KestrelTestApp(postgres), ("Accounts:SessionLifetime", "00:00:03"));
        using var client = await brief.CreateClient().RegisterAsync();
        await using var live = await LiveClient.ConnectAsync(brief, client);
        Assert.True(live.IsConnected);

        await Eventually.TrueAsync(() => !live.IsConnected);

        await client.GetAsync("/api/documents").ShouldBeProblemAsync(401, "not_authenticated");
    }

    [Fact]
    public async Task PagesOfOtherSitesCannotConnect()
    {
        await using var configured = await TestApp.StartAsync(new KestrelTestApp(postgres), ("Hosting:AllowedOrigins:0", "https://review.example.org"));
        using var client = await configured.CreateClient().RegisterAsync();

        foreach (var foreign in new[] { "https://evil.example", "http://127.0.0.1:1", "null" })
        {
            var error = await Assert.ThrowsAsync<HttpRequestException>(() => LiveClient.ConnectAsync(configured, client, foreign));
            Assert.Equal(HttpStatusCode.Forbidden, error.StatusCode);
        }

        foreach (var allowed in new[] { configured.BaseAddress.GetLeftPart(UriPartial.Authority), "https://review.example.org" })
        {
            await using var live = await LiveClient.ConnectAsync(configured, client, allowed);
            Assert.True(live.IsConnected);
        }
    }

    [Fact]
    public async Task RemovingSomeoneWhoIsNotAMemberTellsThemNothing()
    {
        var shared = await SharedDocument.CreateAsync(app);
        var own = await shared.Outsider.PublishAsync();
        await using var outsider = await LiveClient.ConnectAsync(app, shared.Outsider);

        await shared.Owner.SendAsync(HttpMethod.Delete, $"/api/documents/{shared.Id}/members/{shared.Outsider.User.Id}");
        // Messages arrive in order, so once this one is here nothing else was sent before it.
        await shared.Outsider.SendAsync(HttpMethod.Delete, $"/api/documents/{own.Id}");

        await outsider.LosesOrGainsAccessAsync(own.Id);
        Assert.Equal([own.Id], outsider.AccessChanges);
    }
}
