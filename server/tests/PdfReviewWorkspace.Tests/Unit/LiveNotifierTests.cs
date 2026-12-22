using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Logging;
using PdfReviewWorkspace.Api.Live;
using PdfReviewWorkspace.Tests.Support;

namespace PdfReviewWorkspace.Tests.Unit;

/// <summary>By the time a notification goes out the change is committed, so its failure may not reach the sender of the change.</summary>
public sealed class LiveNotifierTests
{
    [Fact]
    public async Task FailingDeliveryIsLoggedAndSwallowed()
    {
        using var log = new TestLog();

        await CreateNotifier(log, () => Task.FromException(new InvalidOperationException("connection lost"))).DocumentChangedAsync(Guid.NewGuid(), 1);

        Assert.Contains(log.Lines, line => line.StartsWith("Warning", StringComparison.Ordinal) && line.Contains("connection lost", StringComparison.Ordinal));
    }

    [Fact]
    public async Task StalledDeliveryDoesNotHoldUpTheRequest()
    {
        using var log = new TestLog();
        var never = new TaskCompletionSource();

        await CreateNotifier(log, () => never.Task).AccessRevokedAsync(Guid.NewGuid(), Guid.NewGuid())
            .WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Contains(log.Lines, line => line.Contains(nameof(TimeoutException), StringComparison.Ordinal));
    }

    private static LiveNotifier CreateNotifier(TestLog log, Func<Task> deliver) =>
        new(new StubHub(new StubSelector(new StubClient(deliver))), new LiveConnections(), new LoggerFactory([log]).CreateLogger<LiveNotifier>());

    private sealed class StubClient(Func<Task> deliver) : IReviewClient
    {
        public Task DocumentChanged(DocumentChangedMessage message) => deliver();

        public Task AccessChanged(AccessChangedMessage message) => deliver();
    }

    private sealed class StubHub(IHubClients<IReviewClient> clients) : IHubContext<ReviewHub, IReviewClient>
    {
        public IHubClients<IReviewClient> Clients => clients;

        public IGroupManager Groups => throw new NotSupportedException();
    }

    /// <summary>Hands out the same client whoever is addressed.</summary>
    private sealed class StubSelector(IReviewClient client) : IHubClients<IReviewClient>
    {
        public IReviewClient All => client;

        public IReviewClient AllExcept(IReadOnlyList<string> excludedConnectionIds) => client;

        public IReviewClient Client(string connectionId) => client;

        public IReviewClient Clients(IReadOnlyList<string> connectionIds) => client;

        public IReviewClient Group(string groupName) => client;

        public IReviewClient GroupExcept(string groupName, IReadOnlyList<string> excludedConnectionIds) => client;

        public IReviewClient Groups(IReadOnlyList<string> groupNames) => client;

        public IReviewClient User(string userId) => client;

        public IReviewClient Users(IReadOnlyList<string> userIds) => client;
    }
}
