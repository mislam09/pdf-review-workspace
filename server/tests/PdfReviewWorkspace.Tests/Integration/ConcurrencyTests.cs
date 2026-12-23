using System.Net;
using System.Net.Http.Json;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Review;
using PdfReviewWorkspace.Tests.Support;
using static PdfReviewWorkspace.Tests.Support.TestOperation;

namespace PdfReviewWorkspace.Tests.Integration;

/// <summary>Requests that really overlap: they run in parallel through the whole server against PostgreSQL.</summary>
public sealed class ConcurrencyTests(PostgresServer postgres, TestApp app) : IClassFixture<TestApp>
{
    [Fact]
    public async Task ParallelWritersGetGaplessUniqueSequences()
    {
        const int batchesPerWriter = 20;
        var shared = await SharedDocument.CreateAsync(app);
        ApiClient[] writers = [shared.Owner, shared.Reviewer];

        var responses = await Task.WhenAll(writers.SelectMany(writer => Enumerable.Range(0, batchesPerWriter).Select(_ =>
        {
            var mark = Guid.NewGuid();
            return Task.Run(() => writer.ApplyAsync(shared.Id, Note(mark), Edit(mark, 1), Reply(mark)));
        })));

        var results = responses.SelectMany(response => response.Results).ToList();
        Assert.All(results, result => Assert.Equal(OperationStatus.Accepted, result.Status));
        var expected = Enumerable.Range(1, writers.Length * batchesPerWriter * 3).Select(number => (long)number).ToList();
        Assert.Equal(expected, results.Select(result => result.Sequence!.Value).Order());

        var changes = (await shared.Viewer.GetChangesAsync(shared.Id)).Changes;
        Assert.Equal(expected, changes.Select(change => change.Sequence));
        Assert.Equal(results.ToDictionary(result => result.Sequence!.Value, result => result.OpId), changes.ToDictionary(change => change.Sequence, change => change.OpId));
    }

    [Fact]
    public async Task OnlyOneOfManyEditsOfTheSameRevisionWins()
    {
        var shared = await SharedDocument.CreateAsync(app);
        var mark = Guid.NewGuid();
        await shared.Reviewer.ApplyAsync(shared.Id, Note(mark));

        var responses = await Task.WhenAll(Enumerable.Range(0, 20).Select(number =>
            Task.Run(async () => (Text: $"Edit {number}", Result: (await shared.Reviewer.ApplyAsync(shared.Id, Edit(mark, 1, $"Edit {number}"))).OnlyResult()))));

        var winner = Assert.Single(responses, response => response.Result.Status == OperationStatus.Accepted);
        winner.Result.IsAccepted(2);
        foreach (var loser in responses.Where(response => response.Text != winner.Text))
        {
            Assert.Equal((winner.Text, 2), (loser.Result.IsConflict(ResultCode.StaleRevision).Annotation!.Body, loser.Result.Current!.Annotation!.Revision));
        }

        Assert.Equal(winner.Text, Assert.Single((await shared.Owner.GetSnapshotAsync(shared.Id)).Annotations).Body);
    }

    [Fact]
    public async Task SameOperationSentInParallelIsAppliedOnce()
    {
        var shared = await SharedDocument.CreateAsync(app);
        var operation = Note();

        var results = await Task.WhenAll(Enumerable.Range(0, 12).Select(_ => Task.Run(async () => (await shared.Reviewer.ApplyAsync(shared.Id, operation)).OnlyResult())));

        Assert.All(results, result => Assert.Equal((OperationStatus.Accepted, 1L, 1), (result.Status, result.Sequence!.Value, result.Revision!.Value)));
        Assert.Single(results, result => !result.Replayed);
        Assert.Single((await shared.Owner.GetSnapshotAsync(shared.Id)).Annotations);
    }

    [Fact]
    public async Task EditAndDeletionAtTheSameTimeNeverKeepADeletedMark()
    {
        var shared = await SharedDocument.CreateAsync(app);
        var marks = Enumerable.Range(0, 15).Select(_ => Guid.NewGuid()).ToList();
        await shared.Reviewer.ApplyAsync(shared.Id, [.. marks.Select(mark => Note(mark))]);

        await Task.WhenAll(marks.Select(async mark =>
        {
            var edit = Task.Run(async () => (await shared.Reviewer.ApplyAsync(shared.Id, Edit(mark, 1))).OnlyResult());
            var delete = Task.Run(async () => (await shared.Owner.ApplyAsync(shared.Id, Delete(mark, 1))).OnlyResult());
            var (edited, deleted) = (await edit, await delete);
            if (edited.Status == OperationStatus.Accepted)
            {
                // The owner decided about a version that no longer existed, and is asked again.
                deleted.IsConflict(ResultCode.StaleRevision);
            }
            else
            {
                edited.IsConflict(ResultCode.EntityDeleted);
                deleted.IsAccepted(2);
            }
        }));
    }

    [Fact]
    public async Task SnapshotsTakenDuringWritesAreConsistent()
    {
        var shared = await SharedDocument.CreateAsync(app);
        var writer = Task.Run(async () =>
        {
            for (var i = 0; i < 60; i++)
            {
                // Two sequences per batch, one of each kind. Seeing half a batch would break the sums below.
                var mark = Guid.NewGuid();
                await shared.Reviewer.ApplyAsync(shared.Id, Note(mark), Reply(mark));
            }
        }, TestContext.Current.CancellationToken);

        var observed = new List<long>();
        while (!writer.IsCompleted)
        {
            var snapshot = await shared.Viewer.GetSnapshotAsync(shared.Id);
            Assert.Equal(snapshot.Sequence, snapshot.Document.LatestSequence);
            Assert.Equal(snapshot.Sequence, snapshot.Annotations.Count + snapshot.Replies.Count);
            Assert.Equal(snapshot.Annotations.Count, snapshot.Replies.Count);
            Assert.Equal(snapshot.Annotations.Count, snapshot.Document.OpenThreads);
            observed.Add(snapshot.Sequence);

            // What was missing in the snapshot is exactly what follows its sequence.
            var next = await shared.Viewer.GetChangesAsync(shared.Id, snapshot.Sequence);
            Assert.Equal(Enumerable.Range(1, next.Changes.Count).Select(offset => snapshot.Sequence + offset), next.Changes.Select(change => change.Sequence));
        }

        await writer;
        Assert.True(observed.Distinct().Count() > 3, "The snapshots did not overlap with the writes, so the test proved nothing.");
    }

    [Fact]
    public async Task MemberRemovedWhileTheirBatchWaitsForTheLockIsRefused()
    {
        var shared = await SharedDocument.CreateAsync(app);
        await using var competing = await CompetingTransaction.LockAsync(app, shared.Id);

        var sending = shared.Reviewer.SendOperationsAsync(shared.Id, Note());
        await competing.CommitWhileSomeoneWaitsAsync($"DELETE FROM document_members WHERE document_id = '{shared.Id}' AND user_id = '{shared.Reviewer.User.Id}'");

        await sending.ShouldBeProblemAsync(404, "document_unavailable");
        Assert.Equal(0, (await shared.Owner.GetSnapshotAsync(shared.Id)).Sequence);
    }

    [Fact]
    public async Task BatchThatWaitedContinuesTheSequenceItFinds()
    {
        var shared = await SharedDocument.CreateAsync(app);
        await using var competing = await CompetingTransaction.LockAsync(app, shared.Id);

        var sending = shared.Reviewer.ApplyAsync(shared.Id, Note());
        await competing.CommitWhileSomeoneWaitsAsync($"UPDATE documents SET latest_sequence = 41 WHERE id = '{shared.Id}'");

        Assert.Equal(42, (await sending).OnlyResult().Sequence);
    }

    [Fact]
    public async Task DocumentDeletedWhileABatchWaitsIsReportedAsGone()
    {
        var shared = await SharedDocument.CreateAsync(app);
        await using var competing = await CompetingTransaction.LockAsync(app, shared.Id);

        var sending = shared.Reviewer.SendOperationsAsync(shared.Id, Note());
        await competing.CommitWhileSomeoneWaitsAsync($"DELETE FROM documents WHERE id = '{shared.Id}'");

        await sending.ShouldBeProblemAsync(404, "document_unavailable");
    }

    [Fact]
    public async Task InvitationRevokedWhileItsAcceptanceWaitsStaysRevoked()
    {
        var shared = await SharedDocument.CreateAsync(app);
        var token = await shared.Owner.InviteAsync(shared.Id, DocumentRole.Reviewer);
        await using var competing = await CompetingTransaction.LockAsync(app, shared.Id);

        var accepting = shared.Outsider.AcceptAsync(token);
        await competing.CommitWhileSomeoneWaitsAsync($"UPDATE invitations SET revoked_at = now() WHERE document_id = '{shared.Id}' AND accepted_at IS NULL");

        await accepting.ShouldBeProblemAsync(410, "invitation_revoked");
        await shared.Outsider.GetAsync($"/api/documents/{shared.Id}").ShouldBeProblemAsync(404, "document_unavailable");
    }

    [Fact]
    public async Task PublicationCompletedWhileItsCancellationWaitsIsKept()
    {
        using var owner = await app.CreateClient().RegisterAsync();
        var document = await ApiClient.ReadAsync<DocumentDto>(await owner.UploadAsync(RepositoryFiles.ReadPdf("text-mixed-sizes.pdf")));
        await using var competing = await CompetingTransaction.LockAsync(app, document.Id);

        var cancelling = owner.SendAsync(HttpMethod.Delete, $"/api/documents/{document.Id}?onlyIfUnpublished=true");
        await competing.CommitWhileSomeoneWaitsAsync($"UPDATE documents SET published_at = now() WHERE id = '{document.Id}'");

        await cancelling.ShouldBeProblemAsync(409, "already_published");
    }

    [Fact]
    public async Task OutsidersNeverQueueForTheLockOfAForeignDocument()
    {
        var shared = await SharedDocument.CreateAsync(app);
        await using var competing = await CompetingTransaction.LockAsync(app, shared.Id);

        // Waiting would tell them that the document exists and is busy, and would hold up its members in turn.
        foreach (var (method, path, body) in new (HttpMethod, string, object?)[]
        {
            (HttpMethod.Delete, "", null),
            (HttpMethod.Patch, "", new { title = "Mine now" }),
            (HttpMethod.Post, "/operations", new { operations = new[] { Note() } }),
            (HttpMethod.Post, "/publish/complete", null),
            (HttpMethod.Post, "/invitations", new { role = "viewer" }),
        })
        {
            await shared.Outsider.SendAsync(method, $"/api/documents/{shared.Id}{path}", body)
                .WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken)
                .ShouldBeProblemAsync(404, "document_unavailable");
        }
    }

    [Fact]
    public async Task ClientThatStopsWaitingIsNotLoggedAsAnError()
    {
        await using var slow = await TestApp.StartAsync(postgres);
        using var client = await slow.CreateClient().RegisterAsync();
        var document = await client.PublishAsync();
        await slow.SlowDownInsertsAsync("changes");
        using var request = new HttpRequestMessage(HttpMethod.Post, $"/api/documents/{document.Id}/operations")
        {
            Content = JsonContent.Create(new { operations = new[] { Note() } }, options: ApiJson.Options),
        };
        request.Headers.Add(AntiforgeryHeader.Name, await client.GetCsrfTokenAsync());
        using var tab = new CancellationTokenSource();

        var sending = client.SendRawAsync(request, tab.Token);
        await Eventually.TrueAsync(async () => await slow.QuerySqlAsync<long>("SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'PgSleep'") > 0);
        await tab.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => sending);

        await Eventually.TrueAsync(() => slow.Log.Lines.Any(line => line.Contains("StatusCode: 499", StringComparison.Ordinal)));
        Assert.DoesNotContain(slow.Log.Lines, line => line.StartsWith("Error", StringComparison.Ordinal));
        Assert.Empty((await client.GetSnapshotAsync(document.Id)).Annotations);
    }

    [Fact]
    public async Task UploadWhoseCommitWasInDoubtKeepsItsFile()
    {
        await using var link = new DatabaseLink(await postgres.CreateDatabaseAsync());
        await using var distant = await TestApp.StartAsync(postgres, ("ConnectionStrings:Default", link.ConnectionString));
        using var client = await distant.CreateClient().RegisterAsync();
        var (pdf, publishKey) = (RepositoryFiles.ReadPdf("text-mixed-sizes.pdf"), Guid.NewGuid());

        link.LoseTheAnswerToTheNextCommit();
        await client.UploadAsync(pdf, publishKey).ShouldBeProblemAsync(503, "temporarily_unavailable");

        // The database did commit, so the retry finds the document, and the document has its file.
        var retried = await client.UploadAsync(pdf, publishKey);
        Assert.Equal(HttpStatusCode.OK, retried.StatusCode);
        var document = await ApiClient.ReadAsync<DocumentDto>(retried);
        var download = await client.GetAsync($"/api/documents/{document.Id}/file");
        Assert.Equal(pdf, await download.Content.ReadAsByteArrayAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task BatchWhoseCommitWasInDoubtIsAppliedOnce()
    {
        await using var link = new DatabaseLink(await postgres.CreateDatabaseAsync());
        await using var distant = await TestApp.StartAsync(postgres, ("ConnectionStrings:Default", link.ConnectionString));
        using var client = await distant.CreateClient().RegisterAsync();
        var document = await client.PublishAsync();
        TestOperation[] batch = [Note(), Note()];

        link.LoseTheAnswerToTheNextCommit();
        await client.SendOperationsAsync(document.Id, batch).ShouldBeProblemAsync(503, "temporarily_unavailable");
        // Sent again while the first commit may still be on its way. The document lock makes it wait for the outcome.
        var retried = await client.ApplyAsync(document.Id, batch);

        Assert.All(retried.Results, result => Assert.True(result.Replayed));
        Assert.Equal(new long?[] { 1, 2 }, retried.Results.Select(result => result.Sequence));
        Assert.Equal(2, (await client.GetSnapshotAsync(document.Id)).Annotations.Count);
    }
}
