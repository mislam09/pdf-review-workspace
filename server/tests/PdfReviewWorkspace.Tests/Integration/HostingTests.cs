using System.Net;
using System.Net.Http.Headers;
using PdfReviewWorkspace.Tests.Support;

namespace PdfReviewWorkspace.Tests.Integration;

/// <summary>Everything around the API: the client's files, response headers, health and trust in proxies.</summary>
public sealed class HostingTests(PostgresServer postgres)
{
    private const string Page = "<!doctype html><title>PDF Review Workspace</title>";
    private const string Immutable = "public, max-age=31536000, immutable";

    [Theory]
    [InlineData("/assets/index-B7f3a1.js", "text/javascript", Immutable)]
    [InlineData("/assets/pdf.worker-C2e4.mjs", "text/javascript", Immutable)]
    [InlineData("/assets/index-9d2.css", "text/css", Immutable)]
    [InlineData("/index.html", "text/html", "no-cache")]
    [InlineData("/sw.js", "text/javascript", "no-cache")]
    [InlineData("/manifest.webmanifest", "application/manifest+json", "no-cache")]
    [InlineData("/pdfjs/wasm/openjpeg.wasm", "application/wasm", "no-cache")]
    [InlineData("/pdfjs/cmaps/Identity-H.bcmap", "application/octet-stream", "no-cache")]
    [InlineData("/pdfjs/standard_fonts/FoxitSans.pfb", "application/octet-stream", "no-cache")]
    [InlineData("/pdfjs/iccs/CGATS001.icc", "application/vnd.iccprofile", "no-cache")]
    public async Task ClientFilesAreServedWithTypeAndCachePolicy(string path, string contentType, string cacheControl)
    {
        await using var app = await StartWithClientAsync(path);
        using var client = app.CreateClient();

        var response = await client.GetAsync(path);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(contentType, response.Content.Headers.ContentType?.MediaType);
        Assert.Equal(CacheControlHeaderValue.Parse(cacheControl), response.Headers.CacheControl);
        AssertSecurityHeaders(response);
    }

    [Fact]
    public async Task PageNavigationsGetTheClientAndNothingElseDoes()
    {
        await using var app = await StartWithClientAsync();
        using var client = app.CreateClient();

        foreach (var path in new[] { "/", "/documents/0190c0de-0000-7000-8000-000000000010", "/some/deep/link?with=query", "/apidocs" })
        {
            var response = await client.GetAsync(path);
            Assert.Equal((path, HttpStatusCode.OK), (path, response.StatusCode));
            Assert.Equal(Page, await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
            Assert.Equal("no-cache", response.Headers.CacheControl?.ToString());
            AssertSecurityHeaders(response);
        }

        foreach (var path in new[] { "/api", "/api/nope", "/API/nope", "/api/documents/not-a-guid", "/hubs/other", "/health/other", "/assets/gone-1a2b.js", "/assets/gone", "/favicon.ico" })
        {
            Assert.Equal("There is nothing at this address.", (await client.GetAsync(path).ShouldBeProblemAsync(404, "not_found")).Detail);
        }

        using var head = new HttpRequestMessage(HttpMethod.Head, "/");
        Assert.Equal(HttpStatusCode.OK, (await client.SendRawAsync(head)).StatusCode);
        await client.SendAsync(HttpMethod.Post, "/").ShouldBeProblemAsync(404, "not_found");
        await client.GetAsync("/api/auth/login").ShouldBeProblemAsync(405, "method_not_allowed");
    }

    [Fact]
    public async Task UnchangedPageIsNotSentAgain()
    {
        await using var app = await StartWithClientAsync();
        using var client = app.CreateClient();
        var first = await client.GetAsync("/");

        using var again = new HttpRequestMessage(HttpMethod.Get, "/");
        again.Headers.IfNoneMatch.Add(first.Headers.ETag!);

        Assert.Equal(HttpStatusCode.NotModified, (await client.SendRawAsync(again)).StatusCode);
    }

    [Fact]
    public async Task ApiWorksWithoutAClientBuild()
    {
        await using var app = await TestApp.StartAsync(postgres);
        using var client = await app.CreateClient().RegisterAsync();

        await client.GetAsync("/").ShouldBeProblemAsync(404, "not_found");
        await client.PublishAsync();
    }

    [Fact]
    public async Task ErrorsAndHealthResponsesCarryTheSecurityHeadersToo()
    {
        await using var app = await TestApp.StartAsync(postgres);
        using var client = app.CreateClient();

        foreach (var path in new[] { "/api/auth/session", "/api/documents", "/api/nope", "/health/live", "/health/ready" })
        {
            AssertSecurityHeaders(await client.GetAsync(path));
        }

        var api = await client.GetAsync("/api/auth/session");
        Assert.Equal("no-store", api.Headers.CacheControl?.ToString());
        Assert.False(api.Headers.Contains("Strict-Transport-Security"));
    }

    [Fact]
    public async Task HttpsModeMarksCookiesSecureAndSendsHsts()
    {
        await using var app = await TestApp.StartAsync(postgres, ("Hosting:Https", "true"), ("AllowedHosts", "review.example.org"));
        using var client = app.CreateClient(new Uri("https://review.example.org"));
        await client.GetCsrfTokenAsync();

        var response = await client.SendAsync(HttpMethod.Post, "/api/auth/register", new { username = "secure.user", displayName = "S", password = ApiClient.Password });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.All(response.Headers.GetValues("Set-Cookie"), cookie => Assert.Contains("secure", cookie, StringComparison.OrdinalIgnoreCase));
        Assert.True(response.Headers.Contains("Strict-Transport-Security"));
        Assert.Contains("wss://review.example.org", response.Headers.GetValues("Content-Security-Policy").Single(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task RequestsForOtherHostNamesAreRefused()
    {
        await using var app = await TestApp.StartAsync(postgres);
        using var client = app.CreateClient(new Uri("http://evil.example"));

        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/auth/session")).StatusCode);
    }

    [Theory]
    [InlineData(null, false)]
    [InlineData("10.9.8.7", false)]
    [InlineData("127.0.0.1", true)]
    public async Task ForwardedSchemeCountsOnlyFromAConfiguredProxy(string? knownProxy, bool trusted)
    {
        await using var app = await TestApp.StartAsync(
            new KestrelTestApp(postgres), knownProxy is null ? [] : [("Hosting:KnownProxies:0", knownProxy)]);
        using var client = app.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/auth/antiforgery");
        request.Headers.Add("X-Forwarded-Proto", "https");
        request.Headers.Add("X-Forwarded-For", "203.0.113.9");

        var response = await client.SendRawAsync(request);

        // With the default policy a cookie is marked Secure when the request is considered HTTPS.
        Assert.Equal(trusted, response.Headers.GetValues("Set-Cookie").Single().Contains("secure", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public async Task HealthTellsRunningFromReady()
    {
        await using var app = await TestApp.StartAsync(postgres);
        using var client = app.CreateClient();
        Assert.Equal("""{"status":"healthy","checks":{}}""", await ReadHealthAsync("/health/live", HttpStatusCode.OK));
        Assert.Equal("""{"status":"healthy","checks":{"database":"healthy","storage":"healthy"}}""", await ReadHealthAsync("/health/ready", HttpStatusCode.OK));

        Directory.Delete(app.UploadsPath);
        Assert.Equal("""{"status":"unhealthy","checks":{"database":"healthy","storage":"unhealthy"}}""", await ReadHealthAsync("/health/ready", HttpStatusCode.ServiceUnavailable));
        await ReadHealthAsync("/health/live", HttpStatusCode.OK);

        async Task<string> ReadHealthAsync(string path, HttpStatusCode status)
        {
            var response = await client.GetAsync(path);
            Assert.Equal(status, response.StatusCode);
            return await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        }
    }

    [Fact]
    public async Task UnreachableDatabaseIsReportedAsTemporary()
    {
        await using var app = await TestApp.StartAsync(
            postgres, ("ConnectionStrings:Default", "Host=127.0.0.1;Port=1;Database=x;Username=x;Password=x;Timeout=2"), ("Database:MigrateOnStartup", "false"));
        using var client = app.CreateClient();

        await client.LoginAsync("someone", ApiClient.Password).ShouldBeProblemAsync(503, "temporarily_unavailable");
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await client.GetAsync("/health/ready")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/health/live")).StatusCode);
    }

    [Fact]
    public async Task DatabaseOutageDoesNotLookLikeASignOut()
    {
        var link = new DatabaseLink(await postgres.CreateDatabaseAsync());
        await using var app = await TestApp.StartAsync(postgres, ("ConnectionStrings:Default", link.ConnectionString));
        using var client = await app.CreateClient().RegisterAsync();

        await link.DisposeAsync();

        await client.GetAsync("/api/auth/session").ShouldBeProblemAsync(503, "temporarily_unavailable");
        await client.GetAsync("/api/documents").ShouldBeProblemAsync(503, "temporarily_unavailable");
    }

    [Theory]
    [InlineData("Limits:MaxPages", "0")]
    [InlineData("Storage:RootPath", "")]
    [InlineData("Storage:OrphanMinimumAge", "00:59:00")]
    [InlineData("RateLimits:ConcurrentUploads", "0")]
    [InlineData("Secrets:Directory", "/does/not/exist")]
    [InlineData("RateLimits:Auth:Requests", "0")]
    [InlineData("RateLimits:Reads:WindowSeconds", "0")]
    [InlineData("Hosting:KnownProxies:0", "proxy.internal")]
    [InlineData("Accounts:SessionLifetime", "00:00:00")]
    [InlineData("PdfInspection:MaxConcurrent", "0")]
    [InlineData("ConnectionStrings:Default", "")]
    public async Task ServerRefusesToStartWithUnusableSettings(string key, string value) =>
        Assert.NotNull(await Record.ExceptionAsync(async () => await TestApp.StartAsync(postgres, (key, value))));

    private async Task<TestApp> StartWithClientAsync(string? extraFile = null)
    {
        var app = new TestApp(postgres);
        var root = Path.Combine(app.DataPath, "wwwroot");
        Directory.CreateDirectory(root);
        await File.WriteAllTextAsync(Path.Combine(root, "index.html"), Page, TestContext.Current.CancellationToken);
        if (extraFile is not null)
        {
            var path = Path.Combine(root, extraFile.TrimStart('/'));
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            await File.WriteAllTextAsync(path, "content", TestContext.Current.CancellationToken);
        }

        return await TestApp.StartAsync(app, ("webroot", root));
    }

    private static void AssertSecurityHeaders(HttpResponseMessage response)
    {
        var policy = response.Headers.GetValues("Content-Security-Policy").Single().Split("; ");
        foreach (var directive in new[]
        {
            "default-src 'self'",
            "script-src 'self' 'wasm-unsafe-eval'",
            "worker-src 'self' blob:",
            "img-src 'self' blob: data:",
            "connect-src 'self' ws://localhost",
            "object-src 'none'",
            "frame-ancestors 'none'",
            "base-uri 'none'",
            "form-action 'self'",
        })
        {
            Assert.Contains(directive, policy);
        }

        Assert.Equal("nosniff", response.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.Equal("no-referrer", response.Headers.GetValues("Referrer-Policy").Single());
        Assert.Equal("same-origin", response.Headers.GetValues("Cross-Origin-Opener-Policy").Single());
        Assert.Contains("camera=()", response.Headers.GetValues("Permissions-Policy").Single(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task SecretsCanComeFromFiles()
    {
        var secrets = Directory.CreateTempSubdirectory("prw-secrets-");
        await File.WriteAllTextAsync(
            Path.Combine(secrets.FullName, "ConnectionStrings__Default"), await postgres.CreateDatabaseAsync() + "\n", TestContext.Current.CancellationToken);

        await using var app = await TestApp.StartAsync(postgres, ("ConnectionStrings:Default", ""), ("Secrets:Directory", secrets.FullName));

        using var client = await app.CreateClient().RegisterAsync();
        await client.PublishAsync();
        secrets.Delete(recursive: true);
    }
}
