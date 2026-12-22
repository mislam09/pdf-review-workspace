using PdfReviewWorkspace.Api.Live;

namespace PdfReviewWorkspace.Tests.Unit;

public sealed class LiveConnectionsTests
{
    private readonly LiveConnections connections = new();
    private readonly Guid user = Guid.NewGuid();
    private readonly Guid document = Guid.NewGuid();

    public LiveConnectionsTests() => connections.Add("a", user, () => { });

    [Fact]
    public void NothingIsDeliveredBeforeMembershipIsConfirmed()
    {
        connections.BeginSubscription("a", document);
        Assert.Empty(connections.FindSubscribers(document));

        Assert.True(connections.ConfirmSubscription("a", document));
        Assert.Equal(["a"], connections.FindSubscribers(document));
    }

    [Fact]
    public void RemovalBetweenMembershipCheckAndConfirmationWins()
    {
        connections.BeginSubscription("a", document);
        connections.RemoveSubscriptions(document, [user]);

        Assert.False(connections.ConfirmSubscription("a", document));
        Assert.Empty(connections.FindSubscribers(document));
    }

    [Fact]
    public void RemovalAffectsOnlyThatUserAndThatDocument()
    {
        var (otherUser, otherDocument) = (Guid.NewGuid(), Guid.NewGuid());
        connections.Add("b", otherUser, () => { });
        foreach (var (connection, target) in new[] { ("a", document), ("a", otherDocument), ("b", document) })
        {
            connections.BeginSubscription(connection, target);
            connections.ConfirmSubscription(connection, target);
        }

        connections.RemoveSubscriptions(document, [user]);

        Assert.Equal(["b"], connections.FindSubscribers(document));
        Assert.Equal(["a"], connections.FindSubscribers(otherDocument));
    }

    [Fact]
    public void AbortClosesEveryConnectionOfTheUser()
    {
        var closed = new List<string>();
        foreach (var id in new[] { "c", "d" })
        {
            // Closing a connection makes SignalR report the disconnect, which removes it from the list.
            connections.Add(id, user, () =>
            {
                connections.Remove(id);
                closed.Add(id);
            });
        }

        connections.Add("e", Guid.NewGuid(), () => closed.Add("e"));
        connections.Abort(user);

        Assert.Equal(["c", "d"], closed.Order());
    }
}
