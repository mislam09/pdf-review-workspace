using System.Net;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Tests.Support;

namespace PdfReviewWorkspace.Tests.Integration;

/// <summary>Limits against abuse, and what must not end up in the log.</summary>
public sealed class ProtectionTests(PostgresServer postgres)
{
    [Fact]
    public async Task SignInAttemptsAreLimitedPerAddress()
    {
        await using var app = await TestApp.StartAsync(new KestrelTestApp(postgres), ("RateLimits:Auth:Requests", "3"), ("RateLimits:Auth:WindowSeconds", "60"));
        using var client = app.CreateClient();
        for (var i = 0; i < 3; i++)
        {
            await client.LoginAsync("someone", ApiClient.Password).ShouldBeProblemAsync(401, "invalid_credentials");
        }

        // A fresh browser on the same address does not get a new allowance.
        using var other = app.CreateClient();
        var limited = await other.LoginAsync("someone.else", ApiClient.Password);
        await limited.ShouldBeProblemAsync(429, "rate_limited");
        Assert.InRange(limited.Headers.RetryAfter!.Delta!.Value.TotalSeconds, 1, 60);
        // Reading is not affected.
        Assert.Equal(HttpStatusCode.OK, (await other.GetAsync("/api/auth/session")).StatusCode);
    }

    [Fact]
    public async Task UploadsOperationsAndInvitationsAreLimitedPerAccount()
    {
        await using var app = await TestApp.StartAsync(
            postgres, ("RateLimits:Uploads:Requests", "1"), ("RateLimits:Operations:Requests", "1"), ("RateLimits:Invitations:Requests", "1"));
        using var client = await app.CreateClient().RegisterAsync();
        using var other = await app.CreateClient().RegisterAsync();
        var document = await client.PublishAsync();
        await client.ApplyAsync(document.Id, TestOperation.Note());
        await client.InviteAsync(document.Id, DocumentRole.Viewer);

        await client.UploadAsync(RepositoryFiles.ReadPdf("text-mixed-sizes.pdf")).ShouldBeProblemAsync(429, "rate_limited");
        await client.SendOperationsAsync(document.Id, TestOperation.Note()).ShouldBeProblemAsync(429, "rate_limited");
        await client.AcceptAsync("x").ShouldBeProblemAsync(429, "rate_limited");
        await other.AcceptAsync("x").ShouldBeProblemAsync(404, "invitation_invalid");
        await other.PublishAsync();
    }

    [Theory]
    [InlineData("snapshot")]
    [InlineData("changes?after=0")]
    [InlineData("file")]
    public async Task ReadingTheReviewAndThePdfIsLimitedPerAccount(string resource)
    {
        await using var app = await TestApp.StartAsync(postgres, ("RateLimits:Reads:Requests", "2"));
        using var client = await app.CreateClient().RegisterAsync();
        using var other = await app.CreateClient().RegisterAsync();
        var document = await client.PublishAsync();
        for (var i = 0; i < 2; i++)
        {
            Assert.Equal(HttpStatusCode.OK, (await client.GetAsync($"/api/documents/{document.Id}/{resource}")).StatusCode);
        }

        var limited = await client.GetAsync($"/api/documents/{document.Id}/{resource}");
        await limited.ShouldBeProblemAsync(429, "rate_limited");
        Assert.InRange(limited.Headers.RetryAfter!.Delta!.Value.TotalSeconds, 1, 60);
        // Work that waits on the device can still be sent, and nobody else is held up.
        await client.ApplyAsync(document.Id, TestOperation.Note());
        await other.GetAsync($"/api/documents/{document.Id}/{resource}").ShouldBeProblemAsync(404, "document_unavailable");
    }

    [Fact]
    public async Task BodiesLargerThanAnEndpointNeedsAreRefused()
    {
        await using var app = await TestApp.StartAsync(new KestrelTestApp(postgres));
        using var client = await app.CreateClient().RegisterAsync();
        var document = await client.PublishAsync();

        await client.SendAsync(HttpMethod.Patch, $"/api/documents/{document.Id}", new { title = new string('x', 70 * 1024) }).ShouldBeProblemAsync(413, "payload_too_large");
        await client.SendOperationsAsync(document.Id, TestOperation.Note(body: new string('x', 17 * 1024 * 1024))).ShouldBeProblemAsync(413, "payload_too_large");
        await client.UploadAsync(HandmadePdf.OfSize((25 * 1024 * 1024) + 1)).ShouldBeProblemAsync(413, "file_too_large");
        Assert.Equal(HttpStatusCode.Created, (await client.UploadAsync(HandmadePdf.OfSize(25 * 1024 * 1024))).StatusCode);

        // Without a declared length, the web server's own limit on the request notices first, in the
        // middle of the body. It answers and hangs up, and a client that is still sending can lose the
        // connection before it reads the answer. Such an attempt proves nothing and is repeated.
        HttpResponseMessage? refused = null;
        await Eventually.TrueAsync(async () => (refused = await TryUploadWithoutLengthAsync(client, 26 * 1024 * 1024)) is not null);
        await refused!.ShouldBeProblemAsync(413, "file_too_large");

        // The largest batch the rules allow still fits: 100 comments of 10,000 three-byte characters.
        var batch = Enumerable.Range(0, 100).Select(_ => TestOperation.Note(body: new string('審', 10_000))).ToArray();
        Assert.Equal(100, (await client.ApplyAsync(document.Id, batch)).LatestSequence);
        Assert.False((await client.GetAsync("/api/auth/session")).Headers.Contains("Server"));
    }

    [Fact]
    public async Task RequestLogShowsTheStatusTheClientGot()
    {
        await using var app = await TestApp.StartAsync(postgres);
        using var client = await app.CreateClient().RegisterAsync();
        var path = $"/api/documents/{Guid.NewGuid()}";

        await client.GetAsync(path + "?token=not-for-the-log").ShouldBeProblemAsync(404, "document_unavailable");

        // The entry is written after the response has been sent.
        await Eventually.TrueAsync(() => FindEntries().Any());
        Assert.Contains("StatusCode: 404", FindEntries().Single(), StringComparison.Ordinal);
        Assert.DoesNotContain(app.Log.Lines, line => line.Contains("not-for-the-log", StringComparison.Ordinal));

        IEnumerable<string> FindEntries() => app.Log.Lines.Where(line =>
            line.Contains("HttpLoggingMiddleware", StringComparison.Ordinal) && line.Contains(path, StringComparison.Ordinal));
    }

    [Fact]
    public async Task LogContainsNoPersonalContentOrSecrets()
    {
        await using var app = await TestApp.StartAsync(postgres);
        const string comment = "Private-comment-text";
        const string fileName = "Private-file-name.pdf";
        const string title = "Private-title";
        using var client = await app.CreateClient().RegisterAsync("Private-display-name");
        using var guest = await app.CreateClient().RegisterAsync("Private-guest-name");
        var document = await ApiClient.ReadAsync<DocumentDto>(
            await client.UploadAsync(RepositoryFiles.ReadPdf("text-mixed-sizes.pdf"), title: title, originalName: fileName));
        await client.PostAsync<DocumentDto>($"/api/documents/{document.Id}/publish/complete");
        var csrfToken = await client.GetCsrfTokenAsync();
        var invitation = await client.InviteAsync(document.Id, DocumentRole.Reviewer);
        await guest.AcceptAsync(invitation);
        await client.ApplyAsync(document.Id, TestOperation.Highlight(body: comment, quote: comment), TestOperation.Note(x: -5000, body: comment));
        await client.SendAsync(HttpMethod.Post, "/api/auth/register", new { username = client.User.Username, displayName = "Private", password = ApiClient.Password });
        await client.LoginAsync(client.User.Username, "wrong-" + ApiClient.Password);

        // Database errors are logged in full, and their text could quote the values that were being written.
        await app.BreakInsertsAsync("operation_receipts");
        await client.SendOperationsAsync(document.Id, TestOperation.Note(body: comment)).ShouldBeProblemAsync(500, "internal_error");

        var log = string.Join('\n', app.Log.Lines);
        Assert.Contains("failure injected by a test", log, StringComparison.Ordinal);
        Assert.Contains(document.Id.ToString(), log, StringComparison.Ordinal);
        string[] secrets =
        [
            comment, fileName, title, "Private-", ApiClient.Password, invitation, csrfToken, client.User.Username, guest.User.Username,
            .. client.Cookies.GetAllCookies().Select(cookie => cookie.Value),
        ];
        Assert.All(secrets, secret => Assert.DoesNotContain(secret, log, StringComparison.Ordinal));
    }

    [Fact]
    public async Task UnfinishedUploadsAreLimitedPerAccount()
    {
        await using var app = await TestApp.StartAsync(postgres, ("RateLimits:ConcurrentUploads", "2"));
        using var client = await app.CreateClient().RegisterAsync();
        using var other = await app.CreateClient().RegisterAsync();
        var token = await client.GetCsrfTokenAsync();
        var pdf = RepositoryFiles.ReadPdf("text-mixed-sizes.pdf");
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        var stalled = Enumerable.Range(0, 2).Select(_ => StallAsync()).ToList();
        await Eventually.TrueAsync(() => app.ListUnfinishedUploads().Count == 2);

        var refused = await client.UploadAsync(pdf);
        await refused.ShouldBeProblemAsync(429, "rate_limited");
        Assert.NotNull(refused.Headers.RetryAfter);
        Assert.Equal(HttpStatusCode.Created, (await other.UploadAsync(pdf)).StatusCode);

        await cancellation.CancelAsync();
        await Task.WhenAll(stalled);
        await Eventually.TrueAsync(async () => (await client.UploadAsync(pdf)).StatusCode == HttpStatusCode.Created);

        async Task StallAsync()
        {
            using var form = ApiClient.UploadForm(
                new Dictionary<string, string> { ["publishKey"] = Guid.NewGuid().ToString(), ["title"] = "T", ["originalName"] = "n.pdf", ["sha256"] = new('0', 64) },
                new StreamContent(new StallingStream(pdf[..1000])));
            using var request = new HttpRequestMessage(HttpMethod.Post, "/api/documents") { Content = form };
            request.Headers.Add("X-CSRF-TOKEN", token);
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => client.SendRawAsync(request, cancellation.Token));
        }
    }

    /// <summary>A body whose length nobody knows in advance, so it is sent in chunks.</summary>
    /// <summary>Returns null when the connection broke before there was an answer.</summary>
    private static async Task<HttpResponseMessage?> TryUploadWithoutLengthAsync(ApiClient client, int size)
    {
        using var form = ApiClient.UploadForm(
            new Dictionary<string, string> { ["publishKey"] = Guid.NewGuid().ToString(), ["title"] = "T", ["originalName"] = "n.pdf", ["sha256"] = new('0', 64) },
            new StreamContent(new UnseekableStream(new byte[size])));
        try
        {
            return await client.SendAsync(HttpMethod.Post, "/api/documents", form);
        }
        catch (HttpRequestException exception) when (exception.InnerException is IOException)
        {
            return null;
        }
    }

    private sealed class UnseekableStream(byte[] content) : ReadOnlyStream
    {
        private int position;

        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
        {
            var count = Math.Min(buffer.Length, content.Length - position);
            content.AsMemory(position, count).CopyTo(buffer);
            position += count;
            return ValueTask.FromResult(count);
        }
    }
}
