using System.Net;
using System.Text;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Review;
using PdfReviewWorkspace.Tests.Support;

namespace PdfReviewWorkspace.Tests.Integration;

public sealed class PublishingTests(PostgresServer postgres, TestApp app) : IClassFixture<TestApp>
{
    private const int MaxFileBytes = 25 * 1024 * 1024;

    [Fact]
    public async Task PublishedFileComesBackUnchanged()
    {
        using var client = await app.CreateClient().RegisterAsync("Ana");
        var pdf = RepositoryFiles.ReadPdf("text-mixed-sizes.pdf");
        var publishKey = Guid.NewGuid();

        var response = await client.UploadAsync(pdf, publishKey, title: " Contract ", originalName: @"C:\work\Entwurf ß 審.pdf");
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var document = await ApiClient.ReadAsync<DocumentDto>(response);

        Assert.Equal($"/api/documents/{document.Id}", response.Headers.Location?.ToString());
        Assert.Equal(("Contract", "Entwurf ß 審.pdf"), (document.Title, document.OriginalName));
        Assert.Equal((RepositoryFiles.Sha256(pdf), pdf.Length), (document.Sha256, document.SizeBytes));
        Assert.Equal((client.User.Id, "Ana", DocumentRole.Owner, publishKey), (document.OwnerId, document.OwnerName, document.Role, document.PublishKey));
        Assert.Equal((0L, null), (document.LatestSequence, document.PublishedAt));

        var download = await client.GetAsync($"/api/documents/{document.Id}/file");
        Assert.Equal(pdf, await download.Content.ReadAsByteArrayAsync(TestContext.Current.CancellationToken));
        Assert.Equal("application/pdf", download.Content.Headers.ContentType?.MediaType);
        Assert.Equal("private, no-store", string.Join(", ", download.Headers.GetValues("Cache-Control").SelectMany(value => value.Split(", ")).Order().Reverse()));
        Assert.Equal(document.Sha256, download.Headers.GetValues("X-Content-SHA256").Single());
        Assert.Equal("nosniff", download.Headers.GetValues("X-Content-Type-Options").Single());
        var disposition = download.Content.Headers.ContentDisposition!;
        Assert.Equal(("attachment", "Entwurf ß 審.pdf"), (disposition.DispositionType, disposition.FileNameStar));
        Assert.Contains($"{document.Id}.pdf", app.ListStoredFiles());
        Assert.Empty(app.ListUnfinishedUploads());
    }

    [Theory]
    [InlineData("encrypted-user-password.pdf", "pdf_encrypted")]
    [InlineData("encrypted-owner-only.pdf", "pdf_encrypted")]
    [InlineData("corrupt.pdf", "pdf_invalid")]
    [InlineData("not-a-pdf.pdf", "pdf_invalid")]
    [InlineData("empty.pdf", "pdf_invalid")]
    [InlineData("pages-251.pdf", "pdf_too_many_pages")]
    public async Task UnusableFilesAreRefusedAndLeaveNothingBehind(string fixture, string code)
    {
        using var client = await app.CreateClient().RegisterAsync();
        await client.UploadAsync(RepositoryFiles.ReadPdf(fixture)).ShouldBeProblemAsync(422, code);
        await AssertNothingWasKeptAsync(client);
    }

    [Theory]
    [InlineData("pages-250.pdf", 250)]
    [InlineData("rotated-cropped.pdf", 5)]
    [InlineData("active-content.pdf", 1)]
    public async Task UsableFilesAreAccepted(string fixture, int pages)
    {
        using var client = await app.CreateClient().RegisterAsync();
        Assert.Equal(pages, (await client.PublishAsync(fixture)).PageCount);
    }

    [Fact]
    public async Task SizeLimitIsExact()
    {
        using var client = await app.CreateClient().RegisterAsync();
        var largest = HandmadePdf.OfSize(MaxFileBytes);
        var tooLarge = HandmadePdf.OfSize(MaxFileBytes + 1);
        Assert.Equal((MaxFileBytes, MaxFileBytes + 1), (largest.Length, tooLarge.Length));

        await client.UploadAsync(tooLarge).ShouldBeProblemAsync(413, "file_too_large");
        await AssertNothingWasKeptAsync(client);
        // Far above the limit the request is refused by its declared length alone.
        await client.UploadAsync(new byte[MaxFileBytes + (1024 * 1024)]).ShouldBeProblemAsync(413, "file_too_large");

        var document = await ApiClient.ReadAsync<DocumentDto>(await client.UploadAsync(largest));
        Assert.Equal(MaxFileBytes, document.SizeBytes);
    }

    [Fact]
    public async Task ParserCrashCostsOnlyTheUpload()
    {
        using var client = await app.CreateClient().RegisterAsync();

        await client.UploadAsync(HandmadePdf.EndlessRecursion()).ShouldBeProblemAsync(422, "pdf_invalid");

        await AssertNothingWasKeptAsync(client);
        await client.PublishAsync();
    }

    [Fact]
    public async Task DamagedTransferCanBeRepeated()
    {
        using var client = await app.CreateClient().RegisterAsync();
        var pdf = RepositoryFiles.ReadPdf("text-mixed-sizes.pdf");
        var publishKey = Guid.NewGuid();

        await client.UploadAsync(pdf[..^1], publishKey, RepositoryFiles.Sha256(pdf)).ShouldBeProblemAsync(422, "checksum_mismatch");
        await AssertNothingWasKeptAsync(client);

        Assert.Equal(HttpStatusCode.Created, (await client.UploadAsync(pdf, publishKey)).StatusCode);
    }

    [Fact]
    public async Task RepeatedPublishReturnsTheSameDocument()
    {
        using var client = await app.CreateClient().RegisterAsync();
        var pdf = RepositoryFiles.ReadPdf("text-mixed-sizes.pdf");
        var publishKey = Guid.NewGuid();
        var first = await ApiClient.ReadAsync<DocumentDto>(await client.UploadAsync(pdf, publishKey));

        var again = await client.UploadAsync(pdf, publishKey, title: "Another title");

        Assert.Equal(HttpStatusCode.OK, again.StatusCode);
        Assert.Equal(first, await ApiClient.ReadAsync<DocumentDto>(again));
        await client.UploadAsync(RepositoryFiles.ReadPdf("signature-field.pdf"), publishKey).ShouldBeProblemAsync(409, "publish_key_mismatch");
        // Claiming the known checksum does not help when the bytes are different.
        await client.UploadAsync(RepositoryFiles.ReadPdf("signature-field.pdf"), publishKey, first.Sha256).ShouldBeProblemAsync(422, "checksum_mismatch");
        Assert.Single((await client.GetAsync<DocumentListResponse>("/api/documents")).Documents);
    }

    [Fact]
    public async Task ParallelPublishesWithOneKeyCreateOneDocument()
    {
        await using var own = await TestApp.StartAsync(postgres);
        await own.SlowDownInsertsAsync("documents");
        using var client = await own.CreateClient().RegisterAsync();
        await client.GetCsrfTokenAsync();
        var pdf = RepositoryFiles.ReadPdf("text-mixed-sizes.pdf");
        var publishKey = Guid.NewGuid();

        var responses = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => client.UploadAsync(pdf, publishKey)));

        var documents = await Task.WhenAll(responses.Select(ApiClient.ReadAsync<DocumentDto>));
        var id = Assert.Single(documents.Select(document => document.Id).Distinct());
        Assert.Single(responses, response => response.StatusCode == HttpStatusCode.Created);
        Assert.Equal([$"{id}.pdf"], own.ListStoredFiles());
        Assert.Empty(own.ListUnfinishedUploads());
        Assert.Equal(1, await own.QuerySqlAsync<long>("SELECT count(*) FROM documents"));
    }

    [Fact]
    public async Task PublishKeysOfDifferentAccountsAreIndependent()
    {
        using var first = await app.CreateClient().RegisterAsync();
        using var second = await app.CreateClient().RegisterAsync();
        var pdf = RepositoryFiles.ReadPdf("text-mixed-sizes.pdf");
        var publishKey = Guid.NewGuid();

        Assert.Equal(HttpStatusCode.Created, (await first.UploadAsync(pdf, publishKey)).StatusCode);
        Assert.Equal(HttpStatusCode.Created, (await second.UploadAsync(pdf, publishKey)).StatusCode);
    }

    [Fact]
    public async Task ParallelUploadsCannotExceedTheDocumentQuota()
    {
        await using var small = await TestApp.StartAsync(postgres, ("Limits:DocumentsPerUser", "3"));
        await small.SlowDownInsertsAsync("documents");
        using var client = await small.CreateClient().RegisterAsync();
        await client.GetCsrfTokenAsync();
        var pdf = RepositoryFiles.ReadPdf("text-mixed-sizes.pdf");

        var responses = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => client.UploadAsync(pdf)));

        Assert.Equal(3, responses.Count(response => response.StatusCode == HttpStatusCode.Created));
        foreach (var refused in responses.Where(response => response.StatusCode != HttpStatusCode.Created))
        {
            await refused.ShouldBeProblemAsync(409, "quota_documents_exceeded");
        }

        Assert.Equal(3, small.ListStoredFiles().Count);
        Assert.Empty(small.ListUnfinishedUploads());

        // Deleting a document makes room again.
        var documents = (await client.GetAsync<DocumentListResponse>("/api/documents")).Documents;
        await client.SendAsync(HttpMethod.Delete, $"/api/documents/{documents[0].Id}");
        Assert.Equal(HttpStatusCode.Created, (await client.UploadAsync(pdf)).StatusCode);
    }

    [Fact]
    public async Task ParallelUploadsCannotExceedTheStorageQuota()
    {
        const int size = 100_000;
        await using var small = await TestApp.StartAsync(postgres, ("Limits:StorageBytesPerUser", "250000"));
        await small.SlowDownInsertsAsync("documents");
        using var client = await small.CreateClient().RegisterAsync();
        await client.GetCsrfTokenAsync();
        var pdf = HandmadePdf.OfSize(size);

        var responses = await Task.WhenAll(Enumerable.Range(0, 6).Select(_ => client.UploadAsync(pdf)));

        Assert.Equal(2, responses.Count(response => response.StatusCode == HttpStatusCode.Created));
        foreach (var refused in responses.Where(response => response.StatusCode != HttpStatusCode.Created))
        {
            await refused.ShouldBeProblemAsync(409, "quota_storage_exceeded");
        }

        // The limit is inclusive, and another account has its own.
        Assert.Equal(HttpStatusCode.Created, (await client.UploadAsync(HandmadePdf.OfSize(50_000))).StatusCode);
        using var other = await small.CreateClient().RegisterAsync();
        Assert.Equal(HttpStatusCode.Created, (await other.UploadAsync(pdf)).StatusCode);
    }

    [Fact]
    public async Task EveryMetadataProblemIsReportedBeforeTheFileIsRead()
    {
        using var client = await app.CreateClient().RegisterAsync();
        using var form = ApiClient.UploadForm(
            new Dictionary<string, string> { ["publishKey"] = "1", ["title"] = " ", ["originalName"] = "", ["sha256"] = "ABC" },
            new StreamContent(new StallingStream([])));

        // Not a single byte of the file ever arrives, so an answer proves that the server did not wait for it.
        var problem = await client.SendAsync(HttpMethod.Post, "/api/documents", form).ShouldBeProblemAsync(400, "validation_failed");

        Assert.Equal(["originalName", "publishKey", "sha256", "title"], problem.Errors!.Keys.Order());
    }

    [Fact]
    public async Task FormsThatDoNotFollowTheUploadFormatAreRefused()
    {
        using var client = await app.CreateClient().RegisterAsync();
        var fields = new Dictionary<string, string>
        {
            ["publishKey"] = Guid.NewGuid().ToString(),
            ["title"] = "T",
            ["originalName"] = "n.pdf",
            ["sha256"] = new('0', 64),
        };
        var file = () => new ByteArrayContent(RepositoryFiles.ReadPdf("signature-field.pdf"));

        var fileFirst = ApiClient.UploadForm(new Dictionary<string, string>(), file());
        fileFirst.Add(new StringContent("T"), "title");
        var unknownField = ApiClient.UploadForm(new Dictionary<string, string>(fields) { ["path"] = "/etc" }, file());
        var tooLong = ApiClient.UploadForm(new Dictionary<string, string>(fields) { ["title"] = new('t', 5000) }, file());
        var cutOff = new StringContent("--b\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\nT", Encoding.UTF8);
        cutOff.Headers.ContentType = System.Net.Http.Headers.MediaTypeHeaderValue.Parse("multipart/form-data; boundary=b");
        HttpContent[] bodies = [fileFirst, ApiClient.UploadForm(fields, file: null), unknownField, tooLong, cutOff, new StringContent("{}", Encoding.UTF8, "application/json")];

        foreach (var body in bodies)
        {
            await client.SendAsync(HttpMethod.Post, "/api/documents", body).ShouldBeProblemAsync(400, "validation_failed");
        }

        await AssertNothingWasKeptAsync(client);
    }

    [Fact]
    public async Task CancelledUploadLeavesNothingVisible()
    {
        await using var own = await TestApp.StartAsync(postgres);
        using var client = await own.CreateClient().RegisterAsync();
        var token = await client.GetCsrfTokenAsync();
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        var pdf = RepositoryFiles.ReadPdf("text-mixed-sizes.pdf");
        using var form = ApiClient.UploadForm(
            new Dictionary<string, string>
            {
                ["publishKey"] = Guid.NewGuid().ToString(),
                ["title"] = "T",
                ["originalName"] = "n.pdf",
                ["sha256"] = RepositoryFiles.Sha256(pdf),
            },
            new StreamContent(new StallingStream(pdf[..1000])));
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/documents") { Content = form };
        request.Headers.Add("X-CSRF-TOKEN", token);

        var sending = client.SendRawAsync(request, cancellation.Token);
        await Eventually.TrueAsync(() => own.ListUnfinishedUploads().Any(path => new FileInfo(path).Length > 0));
        await cancellation.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => sending);

        await Eventually.TrueAsync(() => own.ListUnfinishedUploads().Count == 0);
        Assert.Empty(own.ListStoredFiles());
        Assert.Empty((await client.GetAsync<DocumentListResponse>("/api/documents")).Documents);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task FailedDatabaseWriteAlsoRemovesTheFile(bool atCommit)
    {
        await using var broken = await TestApp.StartAsync(postgres);
        using var client = await broken.CreateClient().RegisterAsync();
        var pdf = RepositoryFiles.ReadPdf("text-mixed-sizes.pdf");
        var publishKey = Guid.NewGuid();
        await broken.BreakInsertsAsync("documents", atCommit);

        await client.UploadAsync(pdf, publishKey).ShouldBeProblemAsync(500, "internal_error");
        Assert.Empty(broken.ListStoredFiles());
        Assert.Empty(broken.ListUnfinishedUploads());

        await broken.RepairInsertsAsync("documents");
        Assert.Equal(HttpStatusCode.Created, (await client.UploadAsync(pdf, publishKey)).StatusCode);
    }

    [Fact]
    public async Task PublicationIsCompletedOnceAndCanOnlyBeCancelledBefore()
    {
        using var client = await app.CreateClient().RegisterAsync();
        var pdf = RepositoryFiles.ReadPdf("text-mixed-sizes.pdf");
        var cancelled = await ApiClient.ReadAsync<DocumentDto>(await client.UploadAsync(pdf));
        await client.ApplyAsync(cancelled.Id, TestOperation.Note());
        Assert.Equal(HttpStatusCode.NoContent, (await client.SendAsync(HttpMethod.Delete, $"/api/documents/{cancelled.Id}?onlyIfUnpublished=true")).StatusCode);
        Assert.DoesNotContain($"{cancelled.Id}.pdf", app.ListStoredFiles());

        var document = await client.PublishAsync();
        Assert.NotNull(document.PublishedAt);
        Assert.Equal(document, await client.PostAsync<DocumentDto>($"/api/documents/{document.Id}/publish/complete"));
        await client.SendAsync(HttpMethod.Delete, $"/api/documents/{document.Id}?onlyIfUnpublished=true").ShouldBeProblemAsync(409, "already_published");
        Assert.Equal(document, await client.GetAsync<DocumentDto>($"/api/documents/{document.Id}"));
    }

    [Fact]
    public async Task DeletingADocumentRemovesEverythingThatBelongsToIt()
    {
        var shared = await SharedDocument.CreateAsync(app);
        var mark = Guid.NewGuid();
        await shared.Reviewer.ApplyAsync(shared.Id, TestOperation.Note(mark), TestOperation.Reply(mark));

        await shared.Owner.SendAsync(HttpMethod.Delete, $"/api/documents/{shared.Id}");

        foreach (var client in new[] { shared.Owner, shared.Reviewer, shared.Viewer })
        {
            await client.GetAsync($"/api/documents/{shared.Id}/snapshot").ShouldBeProblemAsync(404, "document_unavailable");
        }

        Assert.DoesNotContain($"{shared.Id}.pdf", app.ListStoredFiles());
        foreach (var table in new[] { "document_members", "invitations", "annotations", "replies", "changes", "operation_receipts" })
        {
            Assert.Equal((table, 0L), (table, await app.QuerySqlAsync<long>($"SELECT count(*) FROM {table} WHERE document_id = '{shared.Id}'")));
        }
    }

    [Fact]
    public async Task RenamingChangesOnlyTheTitle()
    {
        using var client = await app.CreateClient().RegisterAsync();
        var document = await client.PublishAsync();

        var renamed = await ApiClient.ReadAsync<DocumentDto>(await client.SendAsync(HttpMethod.Patch, $"/api/documents/{document.Id}", new { title = "  New title " }));

        Assert.Equal(document with { Title = "New title", ModifiedAt = renamed.ModifiedAt }, renamed);
        var problem = await client.SendAsync(HttpMethod.Patch, $"/api/documents/{document.Id}", new { title = "" }).ShouldBeProblemAsync(400, "validation_failed");
        Assert.Equal(["title"], problem.Errors!.Keys);
    }

    [Fact]
    public async Task DocumentListCountsOpenAndResolvedThreads()
    {
        using var client = await app.CreateClient().RegisterAsync();
        var document = await client.PublishAsync();
        var (resolved, deleted) = (Guid.NewGuid(), Guid.NewGuid());
        await client.ApplyAsync(
            document.Id,
            TestOperation.Note(),
            TestOperation.Note(),
            TestOperation.Note(resolved),
            TestOperation.Resolve(resolved, 1),
            TestOperation.Reply(resolved),
            TestOperation.Note(deleted),
            TestOperation.Delete(deleted, 1));

        var listed = Assert.Single((await client.GetAsync<DocumentListResponse>("/api/documents")).Documents);

        Assert.Equal((2, 1, 7L), (listed.OpenThreads, listed.ResolvedThreads, listed.LatestSequence));
    }

    private async Task AssertNothingWasKeptAsync(ApiClient client)
    {
        Assert.Empty((await client.GetAsync<DocumentListResponse>("/api/documents")).Documents);
        Assert.Equal(0, await app.QuerySqlAsync<long>($"SELECT count(*) FROM documents WHERE owner_id = '{client.User.Id}'"));
    }

    [Theory]
    [InlineData("report.pdf", "report.pdf")]
    [InlineData("REPORT.PDF", "REPORT.PDF")]
    [InlineData("page.html", "page.html.pdf")]
    [InlineData("\u202Efdp.exe", "fdp.exe.pdf")]
    [InlineData("a\"; filename=\"b.exe", "a\"; filename=\"b.exe.pdf")]
    public async Task DownloadIsAlwaysNamedAsAPdf(string originalName, string downloadName)
    {
        using var client = await app.CreateClient().RegisterAsync();
        var document = await ApiClient.ReadAsync<DocumentDto>(await client.UploadAsync(RepositoryFiles.ReadPdf("signature-field.pdf"), originalName: originalName));
        Assert.StartsWith(document.OriginalName, downloadName, StringComparison.Ordinal);

        var disposition = (await client.GetAsync($"/api/documents/{document.Id}/file")).Content.Headers.ContentDisposition!;

        Assert.Equal(("attachment", downloadName), (disposition.DispositionType, disposition.FileNameStar));
        Assert.Equal(["filename", "filename*"], disposition.Parameters.Select(parameter => parameter.Name));
    }

    [Fact]
    public async Task MissingFileIsAServerErrorThatDoesNotShowItsPath()
    {
        using var client = await app.CreateClient().RegisterAsync();
        var document = await client.PublishAsync();
        File.Delete(Path.Combine(app.FilesPath, $"{document.Id}.pdf"));

        var problem = await client.GetAsync($"/api/documents/{document.Id}/file").ShouldBeProblemAsync(500, "internal_error");

        Assert.DoesNotContain(".pdf", problem.Detail, StringComparison.Ordinal);
    }

    [Fact]
    public async Task DocumentDeletedDuringARepeatedUploadIsPublishedAgain()
    {
        using var client = await app.CreateClient().RegisterAsync();
        var (pdf, publishKey) = (RepositoryFiles.ReadPdf("text-mixed-sizes.pdf"), Guid.NewGuid());
        var first = await ApiClient.ReadAsync<DocumentDto>(await client.UploadAsync(pdf, publishKey));
        var paused = new PausedStream(pdf);
        using var form = ApiClient.UploadForm(
            new Dictionary<string, string>
            {
                ["publishKey"] = publishKey.ToString(),
                ["title"] = "Again",
                ["originalName"] = "n.pdf",
                ["sha256"] = first.Sha256,
            },
            new StreamContent(paused));

        var sending = client.SendAsync(HttpMethod.Post, "/api/documents", form);
        await Eventually.TrueAsync(() => app.ListUnfinishedUploads().Any(path => new FileInfo(path).Length == pdf.Length - 1));
        await client.SendAsync(HttpMethod.Delete, $"/api/documents/{first.Id}");
        paused.Resume();

        var response = await sending;
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.NotEqual(first.Id, (await ApiClient.ReadAsync<DocumentDto>(response)).Id);
    }

    /// <summary>Holds back the last byte of a file until the test allows it.</summary>
    private sealed class PausedStream(byte[] file) : ReadOnlyStream
    {
        private readonly TaskCompletionSource resumed = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private int position;

        public void Resume() => resumed.SetResult();

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
        {
            var available = file.Length - 1 - position;
            if (available == 0)
            {
                await resumed.Task.WaitAsync(cancellationToken);
                available = 1;
            }

            var count = Math.Clamp(available, 0, Math.Min(buffer.Length, file.Length - position));
            file.AsMemory(position, count).CopyTo(buffer);
            position += count;
            return count;
        }
    }
}
