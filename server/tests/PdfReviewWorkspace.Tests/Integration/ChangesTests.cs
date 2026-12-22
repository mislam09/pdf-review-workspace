using PdfReviewWorkspace.Api.Review;
using PdfReviewWorkspace.Tests.Support;
using static PdfReviewWorkspace.Tests.Support.TestOperation;

namespace PdfReviewWorkspace.Tests.Integration;

public sealed class ChangesTests(TestApp app) : IClassFixture<TestApp>
{
    [Fact]
    public async Task PagesCoverTheHistoryWithoutGapsOrRepeats()
    {
        using var client = await app.CreateClient().RegisterAsync();
        var document = await client.PublishAsync();
        await client.ApplyAsync(document.Id, [.. Enumerable.Range(0, 25).Select(_ => Note())]);

        var sequences = new List<long>();
        var pageSizes = new List<int>();
        ChangesResponse page;
        do
        {
            page = await client.GetChangesAsync(document.Id, sequences.LastOrDefault(), limit: 10);
            Assert.Equal(25, page.LatestSequence);
            sequences.AddRange(page.Changes.Select(change => change.Sequence));
            pageSizes.Add(page.Changes.Count);
        }
        while (page.HasMore);

        Assert.Equal(Enumerable.Range(1, 25).Select(number => (long)number), sequences);
        Assert.Equal([10, 10, 5], pageSizes);
        // A last page that is exactly full does not announce another one.
        Assert.False((await client.GetChangesAsync(document.Id, 15, limit: 10)).HasMore);
        var upToDate = await client.GetChangesAsync(document.Id, 25);
        Assert.Empty(upToDate.Changes);
        Assert.False(upToDate.HasMore);
    }

    [Fact]
    public async Task CursorAheadOfTheServerIsReported()
    {
        using var client = await app.CreateClient().RegisterAsync();
        var document = await client.PublishAsync();
        await client.ApplyAsync(document.Id, Note());

        await client.GetAsync($"/api/documents/{document.Id}/changes?after=2").ShouldBeProblemAsync(409, "cursor_ahead");
    }

    [Theory]
    [InlineData("after=-1")]
    [InlineData("after=x")]
    [InlineData("limit=0")]
    [InlineData("limit=501")]
    [InlineData("after=99999999999999999999")]
    public async Task NonsensicalPagingIsRefused(string query)
    {
        using var client = await app.CreateClient().RegisterAsync();
        var document = await client.PublishAsync();

        await client.GetAsync($"/api/documents/{document.Id}/changes?{query}").ShouldBeProblemAsync(400, "validation_failed");
    }

    [Fact]
    public async Task EachChangeShowsTheEntityAsItWasThen()
    {
        using var client = await app.CreateClient().RegisterAsync("Ana");
        var document = await client.PublishAsync();
        var (mark, reply) = (Guid.NewGuid(), Guid.NewGuid());
        TestOperation[] operations = [Note(mark, "One"), Edit(mark, 1, "Two"), Reply(mark, reply, "Hello"), EditReply(reply, 1, "Goodbye"), Resolve(mark, 2)];
        await client.ApplyAsync(document.Id, operations);

        var changes = (await client.GetChangesAsync(document.Id)).Changes;

        Assert.Equal(operations.Select(operation => operation.OpId), changes.Select(change => change.OpId));
        Assert.Equal(["One", "Two", null, null, "Two"], changes.Select(change => change.Annotation?.Body));
        Assert.Equal([null, null, "Hello", "Goodbye", null], changes.Select(change => change.Reply?.Body));
        Assert.Equal([1, 2, 1, 2, 3], changes.Select(change => change.Annotation?.Revision ?? change.Reply!.Revision));
        Assert.All(changes, change => Assert.Equal("Ana", change.Annotation?.AuthorName ?? change.Reply!.AuthorName));
        // The last state in the history is the one a snapshot has.
        var snapshot = await client.GetSnapshotAsync(document.Id);
        Assert.Equal(changes[4].Annotation, snapshot.Annotations.Single());
        Assert.Equal(changes[3].Reply, snapshot.Replies.Single());
    }
}
