using System.Net;
using PdfReviewWorkspace.Api.Auth;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Tests.Support;

namespace PdfReviewWorkspace.Tests.Integration;

public sealed class AccountTests(PostgresServer postgres, TestApp app) : IClassFixture<TestApp>
{
    [Fact]
    public async Task RegistrationSignsInAndTheSessionShowsTheAccount()
    {
        using var client = app.CreateClient();
        var before = await client.GetAsync<SessionResponse>("/api/auth/session");
        Assert.False(before.Authenticated);
        Assert.Null(before.User);
        Assert.Equal(25 * 1024 * 1024, before.Limits.MaxFileBytes);

        var username = $"New.User-{Guid.NewGuid():N}"[..20];
        var registered = await client.PostAsync<SessionResponse>("/api/auth/register", new { username, displayName = "\u202E  Ana  \u2066", password = ApiClient.Password });

        Assert.Equal((username, "Ana"), (registered.User!.Username, registered.User.DisplayName));
        Assert.Equal(registered, await client.GetAsync<SessionResponse>("/api/auth/session"));
    }

    [Fact]
    public async Task SessionCookieIsHiddenFromScriptsAndOtherSites()
    {
        using var client = app.CreateClient();
        var response = await client.SendAsync(HttpMethod.Post, "/api/auth/register", new { username = $"c{Guid.NewGuid():N}"[..20], displayName = "C", password = ApiClient.Password });

        var cookie = Assert.Single(response.Headers.GetValues("Set-Cookie"), value => value.StartsWith("prw_session=", StringComparison.Ordinal));
        Assert.Contains("httponly", cookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("samesite=strict", cookie, StringComparison.OrdinalIgnoreCase);
        // Over plain HTTP on localhost a Secure cookie would never be stored.
        Assert.DoesNotContain("secure", cookie, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task InvalidRegistrationNamesEveryField()
    {
        using var client = app.CreateClient();

        var problem = await client.SendAsync(HttpMethod.Post, "/api/auth/register", new { username = "a b", displayName = "", password = "short" })
            .ShouldBeProblemAsync(400, "validation_failed");

        Assert.Equal(["displayName", "password", "username"], problem.Errors!.Keys.Order());
        await client.SendAsync(HttpMethod.Post, "/api/auth/register", new { username = "abc" }).ShouldBeProblemAsync(400, "validation_failed");
        await client.SendAsync(HttpMethod.Post, "/api/auth/register", new StringContent("username=abc")).ShouldBeProblemAsync(415, "unsupported_media_type");
    }

    [Fact]
    public async Task UsernamesAreUniqueWhateverTheirCase()
    {
        using var first = await app.CreateClient().RegisterAsync();
        using var second = app.CreateClient();

        await second.SendAsync(HttpMethod.Post, "/api/auth/register", new { username = first.User.Username.ToUpperInvariant(), displayName = "X", password = ApiClient.Password })
            .ShouldBeProblemAsync(409, "username_taken");
    }

    [Fact]
    public async Task SimultaneousRegistrationsForOneNameCreateOneAccount()
    {
        var username = $"race{Guid.NewGuid():N}"[..20];
        var responses = await Task.WhenAll(Enumerable.Range(0, 6).Select(async _ =>
        {
            using var client = app.CreateClient();
            return await client.SendAsync(HttpMethod.Post, "/api/auth/register", new { username, displayName = "Racer", password = ApiClient.Password });
        }));

        Assert.Single(responses, response => response.StatusCode == HttpStatusCode.OK);
        foreach (var refused in responses.Where(response => response.StatusCode != HttpStatusCode.OK))
        {
            await refused.ShouldBeProblemAsync(409, "username_taken");
        }
    }

    [Fact]
    public async Task SignInIgnoresCaseAndSignOutEndsTheSession()
    {
        using var client = await app.CreateClient().RegisterAsync();
        var username = client.User.Username;

        Assert.Equal(HttpStatusCode.NoContent, (await client.SendAsync(HttpMethod.Post, "/api/auth/logout")).StatusCode);
        await client.GetAsync("/api/documents").ShouldBeProblemAsync(401, "not_authenticated");

        Assert.Equal(HttpStatusCode.OK, (await client.LoginAsync(username.ToUpperInvariant(), ApiClient.Password)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/documents")).StatusCode);
    }

    [Fact]
    public async Task SigningOutEndsEveryCopyOfTheCookieButNoOtherBrowser()
    {
        using var client = await app.CreateClient().RegisterAsync();
        var document = await client.PublishAsync();
        using var otherBrowser = app.CreateClient();
        await otherBrowser.LoginAsync(client.User.Username, ApiClient.Password);
        using var thief = app.CreateClient().WithStolenCookiesOf(client);
        Assert.Equal(HttpStatusCode.OK, (await thief.SendOperationsAsync(document.Id, TestOperation.Note())).StatusCode);

        await client.SendAsync(HttpMethod.Post, "/api/auth/logout");

        await thief.GetAsync($"/api/documents/{document.Id}/snapshot").ShouldBeProblemAsync(401, "not_authenticated");
        await thief.SendOperationsAsync(document.Id, TestOperation.Note()).ShouldBeProblemAsync(401, "not_authenticated");
        Assert.False((await thief.GetAsync<SessionResponse>("/api/auth/session")).Authenticated);
        Assert.Equal(1, (await otherBrowser.GetSnapshotAsync(document.Id)).Sequence);
    }

    [Fact]
    public async Task SigningInAsSomeoneElseEndsTheFormerSession()
    {
        using var first = await app.CreateClient().RegisterAsync();
        using var second = await app.CreateClient().RegisterAsync();
        using var thief = app.CreateClient().WithStolenCookiesOf(first);

        await first.LoginAsync(second.User.Username, ApiClient.Password);

        Assert.Equal(second.User, (await first.GetAsync<SessionResponse>("/api/auth/session")).User);
        // The copy belongs to neither account now. In particular it has not followed the browser to the new one.
        Assert.Null((await thief.GetAsync<SessionResponse>("/api/auth/session")).User);
    }

    [Fact]
    public async Task SignOutStillEndsASessionThatWasRenewed()
    {
        await using var ownClock = await TestApp.StartAsync(postgres);
        using var client = await ownClock.CreateClient().RegisterAsync();
        ownClock.Clock.Advance(TimeSpan.FromDays(10));
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/documents")).StatusCode);
        using var thief = ownClock.CreateClient().WithStolenCookiesOf(client);
        Assert.Equal(HttpStatusCode.OK, (await thief.GetAsync("/api/documents")).StatusCode);

        await client.SendAsync(HttpMethod.Post, "/api/auth/logout");

        await thief.GetAsync("/api/documents").ShouldBeProblemAsync(401, "not_authenticated");
    }

    [Fact]
    public async Task OnlySessionsNobodyUsesAnyMoreAreForgotten()
    {
        await using var ownClock = await TestApp.StartAsync(postgres);
        using var abandoned = await ownClock.CreateClient().RegisterAsync();
        using var active = await ownClock.CreateClient().RegisterAsync();
        ownClock.Clock.Advance(TimeSpan.FromDays(10));
        await active.GetAsync("/api/documents");
        ownClock.Clock.Advance(TimeSpan.FromDays(10));

        using var latest = await ownClock.CreateClient().RegisterAsync();

        Assert.Equal(HttpStatusCode.OK, (await active.GetAsync("/api/documents")).StatusCode);
        Assert.Equal(2, await ownClock.QuerySqlAsync<long>("SELECT count(*) FROM user_sessions"));
        Assert.Equal(0, await ownClock.QuerySqlAsync<long>($"SELECT count(*) FROM user_sessions WHERE user_id = '{abandoned.User.Id}'"));
    }

    [Fact]
    public async Task UnknownUserWrongPasswordAndLockedAccountLookTheSame()
    {
        await using var strict = await TestApp.StartAsync(postgres, ("Accounts:MaxFailedSignIns", "3"));
        using var owner = await strict.CreateClient().RegisterAsync();
        using var client = strict.CreateClient();
        var username = owner.User.Username;

        var unknown = await client.LoginAsync("nobody.here", ApiClient.Password).ShouldBeProblemAsync(401, "invalid_credentials");
        for (var attempt = 0; attempt < 3; attempt++)
        {
            Assert.Equivalent(unknown, await client.LoginAsync(username, "wrong password").ShouldBeProblemAsync(401, "invalid_credentials"));
        }

        // The account is locked now, so even the right password is refused, with the same answer.
        Assert.Equivalent(unknown, await client.LoginAsync(username, ApiClient.Password).ShouldBeProblemAsync(401, "invalid_credentials"));

        await strict.ExecuteSqlAsync("UPDATE users SET lockout_end = now() - interval '1 second'");
        Assert.Equal(HttpStatusCode.OK, (await client.LoginAsync(username, ApiClient.Password)).StatusCode);
    }

    [Theory]
    [InlineData("POST", "/api/auth/login")]
    [InlineData("POST", "/api/auth/register")]
    [InlineData("POST", "/api/auth/logout")]
    [InlineData("POST", "/api/documents")]
    [InlineData("PATCH", "/api/documents/0190c0de-0000-7000-8000-000000000010")]
    [InlineData("DELETE", "/api/documents/0190c0de-0000-7000-8000-000000000010")]
    public async Task ChangesNeedAnAntiforgeryToken(string method, string path)
    {
        using var client = await app.CreateClient().RegisterAsync();
        await client.GetCsrfTokenAsync();

        using var missing = new HttpRequestMessage(new HttpMethod(method), path);
        await client.SendRawAsync(missing).ShouldBeProblemAsync(400, "csrf_invalid");

        using var invented = new HttpRequestMessage(new HttpMethod(method), path);
        invented.Headers.Add(AntiforgeryHeader.Name, "made-up");
        await client.SendRawAsync(invented).ShouldBeProblemAsync(400, "csrf_invalid");
    }

    [Fact]
    public async Task AntiforgeryTokensBelongToOneAccount()
    {
        using var client = app.CreateClient();
        var anonymousToken = await client.GetCsrfTokenAsync();
        await client.RegisterAsync();

        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/auth/logout");
        request.Headers.Add(AntiforgeryHeader.Name, anonymousToken);
        await client.SendRawAsync(request).ShouldBeProblemAsync(400, "csrf_invalid");
    }

    [Fact]
    public async Task ActivityExtendsASessionAndInactivityEndsIt()
    {
        await using var ownClock = await TestApp.StartAsync(postgres);
        using var client = await ownClock.CreateClient().RegisterAsync();

        ownClock.Clock.Advance(TimeSpan.FromDays(10));
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/documents")).StatusCode);
        ownClock.Clock.Advance(TimeSpan.FromDays(10));
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/documents")).StatusCode);

        await client.GetCsrfTokenAsync();
        ownClock.Clock.Advance(TimeSpan.FromDays(15));
        await client.GetAsync("/api/documents").ShouldBeProblemAsync(401, "not_authenticated");
        Assert.False((await client.GetAsync<SessionResponse>("/api/auth/session")).Authenticated);
    }

    [Fact]
    public async Task WriteAfterTheSessionExpiredAsksForSignInAndNotForAToken()
    {
        await using var ownClock = await TestApp.StartAsync(postgres);
        using var client = await ownClock.CreateClient().RegisterAsync();
        // This token is bound to the session and becomes invalid together with it.
        await client.GetCsrfTokenAsync();
        ownClock.Clock.Advance(TimeSpan.FromDays(15));

        await client.SendOperationsAsync(Guid.NewGuid(), TestOperation.Note()).ShouldBeProblemAsync(401, "not_authenticated");
    }

    [Fact]
    public async Task AccountsDoNotSeeEachOthersDocuments()
    {
        using var first = await app.CreateClient().RegisterAsync();
        using var second = await app.CreateClient().RegisterAsync();
        var document = await first.PublishAsync();

        Assert.Equal([document.Id], (await first.GetAsync<DocumentListResponse>("/api/documents")).Documents.Select(item => item.Id));
        Assert.Empty((await second.GetAsync<DocumentListResponse>("/api/documents")).Documents);
    }

    [Theory]
    [InlineData("nul\0byte")]
    [InlineData("")]
    [InlineData("no such name")]
    public async Task SignInWithAnImpossibleNameFailsLikeAnyOther(string username)
    {
        using var client = app.CreateClient();

        await client.LoginAsync(username, ApiClient.Password).ShouldBeProblemAsync(401, "invalid_credentials");
    }
}
