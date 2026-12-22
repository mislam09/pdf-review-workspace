using System.Net;
using System.Text;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Review;
using PdfReviewWorkspace.Tests.Support;
using static PdfReviewWorkspace.Tests.Support.TestOperation;

namespace PdfReviewWorkspace.Tests.Integration;

public sealed class OperationTests(PostgresServer postgres, TestApp app) : IClassFixture<TestApp>
{
    [Fact]
    public async Task BatchIsAppliedInOrderAndDescribedPrecisely()
    {
        var shared = await SharedDocument.CreateAsync(app);
        var (markId, replyId) = (Guid.NewGuid(), Guid.NewGuid());
        var before = DateTimeOffset.UtcNow.AddSeconds(-1);

        var response = await shared.Reviewer.ApplyAsync(
            shared.Id,
            Highlight(markId, body: "First", quote: "It’s “here”"),
            Edit(markId, 1, "Second", "pink"),
            Resolve(markId, 2),
            Reply(markId, replyId, "Agreed"));

        Assert.Equal(4, response.LatestSequence);
        Assert.Equal(new long?[] { 1, 2, 3, 4 }, response.Results.Select(result => result.Sequence));
        Assert.Equal(new int?[] { 1, 2, 3, 1 }, response.Results.Select(result => result.Revision));
        Assert.All(response.Results, result => result.IsAccepted(result.Revision!.Value));
        Assert.All(response.Results, result => Assert.False(result.Replayed));

        var snapshot = await shared.Owner.GetSnapshotAsync(shared.Id);
        var mark = Assert.Single(snapshot.Annotations);
        Assert.Equal((markId, "Second", "It’s “here”", AnnotationColor.Pink, true, 3), (mark.Id, mark.Body, mark.Quote, mark.Color, mark.Resolved, mark.Revision));
        Assert.Equal((shared.Reviewer.User.Id, "Reviewer"), (mark.AuthorId, mark.AuthorName));
        Assert.InRange(mark.CreatedAt, before, DateTimeOffset.UtcNow.AddSeconds(1));
        Assert.Equal(Rectangle(60, 660, 300, 680), Assert.IsType<HighlightGeometry>(mark.Geometry).Quads.Single().Corners.SelectMany(corner => new[] { corner.X, corner.Y }));
        var reply = Assert.Single(snapshot.Replies);
        Assert.Equal((replyId, markId, "Agreed", 1), (reply.Id, reply.AnnotationId, reply.Body, reply.Revision));
        Assert.Equal(4, snapshot.Sequence);
    }

    [Fact]
    public async Task EveryResultCodeReachesTheClient()
    {
        await using var small = await TestApp.StartAsync(postgres, ("Limits:MaxEntitiesPerDocument", "3"));
        var shared = await SharedDocument.CreateAsync(small);
        var (mark, gone, reply) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        var first = Note(mark);
        await shared.Reviewer.ApplyAsync(shared.Id, first, Note(gone), Delete(gone, 1), Reply(mark, reply));
        var codes = new List<ResultCode>();

        await RejectedAsync(shared.Reviewer, Note(mark), ResultCode.EntityExists);
        await RejectedAsync(shared.Reviewer, Edit(Guid.NewGuid(), 1), ResultCode.EntityNotFound);
        await RejectedAsync(shared.Reviewer, Reply(Guid.NewGuid()), ResultCode.ParentNotFound);
        await RejectedAsync(shared.Reviewer, Reply(gone), ResultCode.ParentDeleted);
        await RejectedAsync(shared.Owner, Edit(mark, 1), ResultCode.NotPermitted);
        await RejectedAsync(shared.Owner, EditReply(reply, 1), ResultCode.NotPermitted);
        await RejectedAsync(shared.Reviewer, Note(x: 5000), ResultCode.InvalidPayload);
        await RejectedAsync(shared.Reviewer, first with { ExpectedRevision = 1 }, ResultCode.OpIdReused);
        var stale = await ConflictAsync(shared.Reviewer, Edit(mark, 7), ResultCode.StaleRevision);
        Assert.Equal((EntityType.Annotation, mark, 1, null), (stale.EntityType, stale.Annotation!.Id, stale.Annotation.Revision, stale.Reply));
        var staleReply = await ConflictAsync(shared.Reviewer, EditReply(reply, 2), ResultCode.StaleRevision);
        Assert.Equal((EntityType.Reply, reply, 1, null), (staleReply.EntityType, staleReply.Reply!.Id, staleReply.Reply.Revision, staleReply.Annotation));
        var tombstone = await ConflictAsync(shared.Reviewer, Edit(gone, 1), ResultCode.EntityDeleted);
        Assert.Equal((true, "", 2), (tombstone.Annotation!.Deleted, tombstone.Annotation.Body, tombstone.Annotation.Revision));
        await shared.Reviewer.ApplyAsync(shared.Id, Note());
        await RejectedAsync(shared.Reviewer, Note(), ResultCode.EntityLimitReached);

        Assert.Equal(Enum.GetValues<ResultCode>().Order(), codes.Distinct().Order());
        // None of the refused operations used up a sequence or changed anything.
        Assert.Equal(5, (await shared.Owner.GetSnapshotAsync(shared.Id)).Sequence);

        async Task RejectedAsync(ApiClient client, TestOperation operation, ResultCode code)
        {
            (await client.ApplyAsync(shared.Id, operation)).OnlyResult().IsRejected(code);
            codes.Add(code);
        }

        async Task<CurrentEntityDto> ConflictAsync(ApiClient client, TestOperation operation, ResultCode code)
        {
            codes.Add(code);
            return (await client.ApplyAsync(shared.Id, operation)).OnlyResult().IsConflict(code);
        }
    }

    [Fact]
    public async Task RepeatedBatchReturnsTheOriginalOutcomes()
    {
        var shared = await SharedDocument.CreateAsync(app);
        var mark = Guid.NewGuid();
        TestOperation[] batch = [Note(mark), Edit(mark, 1), Edit(mark, 1, "Stale"), Edit(Guid.NewGuid(), 1)];
        var original = await shared.Reviewer.ApplyAsync(shared.Id, batch);
        // Somebody moves the mark on before the client asks again.
        await shared.Owner.ApplyAsync(shared.Id, Resolve(mark, 2));

        var repeated = await shared.Reviewer.ApplyAsync(shared.Id, batch);

        Assert.All(repeated.Results, result => Assert.True(result.Replayed));
        Assert.Equal(
            original.Results.Select(result => (result.OpId, result.Status, result.Sequence, result.Revision, result.Code, result.Message)),
            repeated.Results.Select(result => (result.OpId, result.Status, result.Sequence, result.Revision, result.Code, result.Message)));
        // The conflict shows the mark as it is now, not as it was when the conflict arose.
        Assert.Equal(2, original.Results[2].Current!.Annotation!.Revision);
        Assert.Equal((3, true), (repeated.Results[2].Current!.Annotation!.Revision, repeated.Results[2].Current!.Annotation!.Resolved));
        Assert.Equal(3, repeated.LatestSequence);
        Assert.Equal(3, (await shared.Owner.GetChangesAsync(shared.Id)).Changes.Count);
    }

    [Fact]
    public async Task OperationIdCannotBeReusedForAnotherChangeOrByAnotherPerson()
    {
        var shared = await SharedDocument.CreateAsync(app);
        var original = Note(body: "Mine");
        await shared.Reviewer.ApplyAsync(shared.Id, original);

        (await shared.Reviewer.ApplyAsync(shared.Id, Note(original.EntityId, "Other text") with { OpId = original.OpId })).OnlyResult().IsRejected(ResultCode.OpIdReused);
        (await shared.Reviewer.ApplyAsync(shared.Id, original with { EntityId = Guid.NewGuid() })).OnlyResult().IsRejected(ResultCode.OpIdReused);
        (await shared.Owner.ApplyAsync(shared.Id, original)).OnlyResult().IsRejected(ResultCode.OpIdReused);

        // The refusals did not overwrite the stored outcome.
        var replayed = (await shared.Reviewer.ApplyAsync(shared.Id, original)).OnlyResult();
        replayed.IsAccepted(1);
        Assert.True(replayed.Replayed);
        Assert.Equal("Mine", Assert.Single((await shared.Owner.GetSnapshotAsync(shared.Id)).Annotations).Body);
    }

    [Fact]
    public async Task OperationIdsOfDifferentDocumentsAreIndependent()
    {
        using var client = await app.CreateClient().RegisterAsync();
        var (first, second) = (await client.PublishAsync(), await client.PublishAsync());
        var operation = Note();

        (await client.ApplyAsync(first.Id, operation)).OnlyResult().IsAccepted(1);
        var other = (await client.ApplyAsync(second.Id, operation)).OnlyResult();

        other.IsAccepted(1);
        Assert.False(other.Replayed);
    }

    [Fact]
    public async Task MalformedBatchesAreRefusedAsAWhole()
    {
        var shared = await SharedDocument.CreateAsync(app);
        var valid = Note();
        const string id = "0190c0de-0000-7000-8000-000000000020";
        string[] bodies =
        [
            "",
            "null",
            "[]",
            "{}",
            """{"operations":null}""",
            """{"operations":[]}""",
            """{"operations":[null]}""",
            """{"operations":"all"}""",
            $$$"""{"operations":[{"entityId":"{{{id}}}","expectedRevision":1,"type":"annotation.delete","payload":{}}]}""",
            $$$"""{"operations":[{"opId":"17","entityId":"{{{id}}}","expectedRevision":1,"type":"annotation.delete","payload":{}}]}""",
            $$$"""{"operations":[{"opId":"{{{id}}}","entityId":"mark-1","expectedRevision":1,"type":"annotation.delete","payload":{}}]}""",
            $$$"""{"operations":[{"opId":"{{{id}}}","entityId":"{{{id}}}","expectedRevision":1,"type":"annotation.delete","payload":{}}""",
            // Property names that are repeated or not valid text make the JSON itself ambiguous.
            $$$"""{"operations":[{"opId":"{{{id}}}","entityId":"{{{id}}}","expectedRevision":1,"type":"reply.update","payload":{"body":"a","body":"b"}}]}""",
            $$$"""{"operations":[{"opId":"{{{id}}}","entityId":"{{{id}}}","expectedRevision":1,"type":"reply.update","payload":{"body":"a","\ud83d":1}}]}""",
        ];

        foreach (var body in bodies)
        {
            await shared.Reviewer.SendAsync(HttpMethod.Post, Path(shared.Id), new StringContent(body, Encoding.UTF8, "application/json"))
                .ShouldBeProblemAsync(400, "invalid_batch");
        }

        await shared.Reviewer.SendOperationsAsync(shared.Id, valid, Note() with { OpId = valid.OpId }).ShouldBeProblemAsync(400, "invalid_batch");
        await shared.Reviewer.SendOperationsAsync(shared.Id, [.. Enumerable.Range(0, 101).Select(_ => Note())]).ShouldBeProblemAsync(400, "invalid_batch");
        Assert.Equal(0, (await shared.Reviewer.ApplyAsync(shared.Id, [.. Enumerable.Range(0, 100).Select(_ => Edit(Guid.NewGuid(), 1))])).LatestSequence);
        (await shared.Reviewer.ApplyAsync(shared.Id, valid)).OnlyResult().IsAccepted(1);
    }

    [Fact]
    public async Task BodyLargerThanAnyValidBatchIsRefused()
    {
        var shared = await SharedDocument.CreateAsync(app);
        var response = await shared.Reviewer.SendOperationsAsync(shared.Id, Note(body: new string('x', 17 * 1024 * 1024)));

        // The test server enforces no body limits, so here the payload rule catches it. KestrelTests covers the limit.
        (await ApiClient.ReadAsync<OperationsResponse>(response)).OnlyResult().IsRejected(ResultCode.InvalidPayload);
    }

    [Theory]
    [InlineData("<img src=x onerror=alert(1)><script>alert(1)</script>")]
    [InlineData("'; DROP TABLE annotations; --")]
    [InlineData("مرحبا \u202Eעברית 審閲 🙂 e\u0301\r\n\tline")]
    [InlineData("  leading and trailing  ")]
    public async Task TextIsStoredExactlyAsSent(string text)
    {
        using var client = await app.CreateClient().RegisterAsync();
        var document = await client.PublishAsync();
        var mark = Guid.NewGuid();

        await client.ApplyAsync(document.Id, Highlight(mark, body: text, quote: text), Reply(mark, body: text));

        var snapshot = await client.GetSnapshotAsync(document.Id);
        Assert.Equal((text, text), (snapshot.Annotations[0].Body, snapshot.Annotations[0].Quote));
        Assert.Equal(text, snapshot.Replies[0].Body);
        Assert.Equal(text, (await client.GetChangesAsync(document.Id)).Changes[0].Annotation!.Body);
    }

    [Theory]
    [InlineData("""{"color":"blue","body":"\ud83d"}""")]
    [InlineData("""{"color":"blue","body":"a\u0000b"}""")]
    [InlineData("""[[[[[[[[[[[[[[[[1]]]]]]]]]]]]]]]]""")]
    public async Task UnstorablePayloadIsRejectedAndNotAServerError(string payload)
    {
        using var client = await app.CreateClient().RegisterAsync();
        var document = await client.PublishAsync();
        var mark = Note();
        await client.ApplyAsync(document.Id, mark);
        var body = $$$"""{"operations":[{"opId":"{{{Guid.NewGuid()}}}","entityId":"{{{mark.EntityId}}}","expectedRevision":1,"type":"annotation.update","payload":{{{payload}}}}]}""";

        var response = await client.PostAsync<OperationsResponse>(Path(document.Id), new StringContent(body, Encoding.UTF8, "application/json"));

        response.OnlyResult().IsRejected(ResultCode.InvalidPayload);
    }

    [Fact]
    public async Task GeometryIsCheckedAgainstThePageItIsOn()
    {
        using var client = await app.CreateClient().RegisterAsync();
        var document = await client.PublishAsync("rotated-cropped.pdf");

        // The crop box of pages 0 to 3 is [50 70 550 730], whatever their rotation. Page 4 starts at a negative origin.
        for (var page = 0; page < 4; page++)
        {
            (await client.ApplyAsync(document.Id, Note(x: 52, y: 725, pageIndex: page))).OnlyResult().IsAccepted(1);
            (await client.ApplyAsync(document.Id, Note(x: 20, y: 400, pageIndex: page))).OnlyResult().IsRejected(ResultCode.InvalidPayload);
            (await client.ApplyAsync(document.Id, Note(x: 700, y: 400, pageIndex: page))).OnlyResult().IsRejected(ResultCode.InvalidPayload);
        }

        var box = RepositoryFiles.FixtureManifest.GetProperty("rotated-cropped.pdf").GetProperty("pages")[4].GetProperty("cropBox");
        var (left, bottom) = (box[0].GetDouble(), box[1].GetDouble());
        Assert.True(left < 0 && bottom < 0);
        (await client.ApplyAsync(document.Id, Note(x: left + 5, y: bottom + 5, pageIndex: 4))).OnlyResult().IsAccepted(1);
        (await client.ApplyAsync(document.Id, Note(x: left - 5, y: bottom + 5, pageIndex: 4))).OnlyResult().IsRejected(ResultCode.InvalidPayload);
        (await client.ApplyAsync(document.Id, Note(pageIndex: 5))).OnlyResult().IsRejected(ResultCode.InvalidPayload);
    }

    [Fact]
    public async Task DeletedTextDisappearsFromHistoryAndDatabase()
    {
        const string secret = "Very private remark";
        var shared = await SharedDocument.CreateAsync(app);
        var (mark, reply, other) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        await shared.Reviewer.ApplyAsync(
            shared.Id,
            Highlight(mark, body: secret, quote: secret),
            Edit(mark, 1, secret + " 2"),
            Reply(mark, reply, secret),
            Note(other, "Stays"));
        await shared.Owner.ApplyAsync(shared.Id, Reply(mark, body: secret), Delete(mark, 2));

        var history = await shared.Viewer.GetAsync($"/api/documents/{shared.Id}/changes?after=0");
        Assert.DoesNotContain(secret, await history.Content.ReadAsStringAsync(TestContext.Current.CancellationToken), StringComparison.Ordinal);
        var changes = (await shared.Viewer.GetChangesAsync(shared.Id)).Changes;
        Assert.Equal([1, 2, 3, 4, 5, 6], changes.Select(change => change.Sequence));
        Assert.All(changes.Where(change => change.Annotation?.Id == mark), change => Assert.Equal(("", null), (change.Annotation!.Body, change.Annotation.Quote)));
        Assert.All(changes.Where(change => change.Reply is not null), change => Assert.Equal("", change.Reply!.Body));
        Assert.Equal("Stays", changes[3].Annotation!.Body);
        Assert.True(changes[^1].Annotation!.Deleted);

        foreach (var table in new[] { "annotations", "replies", "changes", "operation_receipts" })
        {
            Assert.Equal((table, 0L), (table, await app.QuerySqlAsync<long>($"SELECT count(*) FROM {table} t WHERE document_id = '{shared.Id}' AND t::text LIKE '%{secret}%'")));
        }

        // Deleting one reply blanks that reply and leaves the rest of its thread alone.
        var (kept, removed) = (Guid.NewGuid(), Guid.NewGuid());
        await shared.Reviewer.ApplyAsync(shared.Id, Reply(other, kept, "Kept"), Reply(other, removed, secret), DeleteReply(removed, 1));
        var snapshot = await shared.Viewer.GetSnapshotAsync(shared.Id);
        Assert.Equal((other, kept), (Assert.Single(snapshot.Annotations).Id, Assert.Single(snapshot.Replies).Id));
        Assert.Equal(0, await app.QuerySqlAsync<long>($"SELECT count(*) FROM changes WHERE document_id = '{shared.Id}' AND state::text LIKE '%{secret}%'"));
    }

    [Fact]
    public async Task LateEditDoesNotBringADeletedMarkBack()
    {
        var shared = await SharedDocument.CreateAsync(app);
        var (mark, reply) = (Guid.NewGuid(), Guid.NewGuid());
        await shared.Reviewer.ApplyAsync(shared.Id, Note(mark), Reply(mark, reply));
        await shared.Owner.ApplyAsync(shared.Id, Delete(mark, 1));

        // What a device sends that was offline during the deletion.
        var late = await shared.Reviewer.ApplyAsync(
            shared.Id, Edit(mark, 1), Resolve(mark, 1), Note(mark), EditReply(reply, 1), Reply(mark), Delete(mark, 1));

        Assert.True(late.Results[0].IsConflict(ResultCode.EntityDeleted).Annotation!.Deleted);
        late.Results[1].IsConflict(ResultCode.EntityDeleted);
        late.Results[2].IsRejected(ResultCode.EntityExists);
        Assert.True(late.Results[3].IsConflict(ResultCode.EntityDeleted).Reply!.Deleted);
        late.Results[4].IsRejected(ResultCode.ParentDeleted);
        late.Results[5].IsConflict(ResultCode.EntityDeleted);
        var snapshot = await shared.Owner.GetSnapshotAsync(shared.Id);
        Assert.Empty(snapshot.Annotations);
        Assert.Empty(snapshot.Replies);
        Assert.Equal(3, snapshot.Sequence);
    }

    [Fact]
    public async Task RemovedMemberCannotReplayAndReturnsWithTheNewRole()
    {
        var shared = await SharedDocument.CreateAsync(app);
        var operation = Note();
        await shared.Reviewer.ApplyAsync(shared.Id, operation);

        await shared.Owner.SendAsync(HttpMethod.Delete, $"/api/documents/{shared.Id}/members/{shared.Reviewer.User.Id}");
        await shared.Reviewer.SendOperationsAsync(shared.Id, operation).ShouldBeProblemAsync(404, "document_unavailable");

        await SharedDocument.JoinAsync(shared.Owner, shared.Reviewer, shared.Id, DocumentRole.Viewer);
        await shared.Reviewer.SendOperationsAsync(shared.Id, operation).ShouldBeProblemAsync(403, "read_only_role");
    }

    [Theory]
    [InlineData("changes", false)]
    [InlineData("operation_receipts", false)]
    [InlineData("operation_receipts", true)]
    public async Task FailureInTheMiddleOfABatchLeavesNothing(string table, bool atCommit)
    {
        await using var broken = await TestApp.StartAsync(postgres);
        var shared = await SharedDocument.CreateAsync(broken);
        var mark = Guid.NewGuid();
        await shared.Reviewer.ApplyAsync(shared.Id, Note(mark, "Before"));
        TestOperation[] batch = [Edit(mark, 1, "After"), Reply(mark), Note()];
        await broken.BreakInsertsAsync(table, atCommit);

        await shared.Reviewer.SendOperationsAsync(shared.Id, batch).ShouldBeProblemAsync(500, "internal_error");

        var snapshot = await shared.Owner.GetSnapshotAsync(shared.Id);
        Assert.Equal(("Before", 1, 1L), (Assert.Single(snapshot.Annotations).Body, snapshot.Annotations[0].Revision, snapshot.Sequence));
        Assert.Empty(snapshot.Replies);
        Assert.Single((await shared.Owner.GetChangesAsync(shared.Id)).Changes);
        Assert.Equal(1, await broken.QuerySqlAsync<long>("SELECT count(*) FROM operation_receipts"));

        // The client sends the same batch again and continues without a gap.
        await broken.RepairInsertsAsync(table);
        var retried = await shared.Reviewer.ApplyAsync(shared.Id, batch);
        Assert.Equal(new long?[] { 2, 3, 4 }, retried.Results.Select(result => result.Sequence));
        Assert.All(retried.Results, result => Assert.False(result.Replayed));
    }

    private static string Path(Guid documentId) => $"/api/documents/{documentId}/operations";
}
