using Microsoft.AspNetCore.SignalR;

namespace PdfReviewWorkspace.Api.Live;

/// <summary>
/// Tells connected clients about committed changes. Callers invoke it after their transaction has
/// committed. Notifications are a convenience on top of polling, so a failure is logged and never
/// reaches the request that caused it.
/// </summary>
public sealed partial class LiveNotifier(IHubContext<ReviewHub, IReviewClient> hub, LiveConnections connections, ILogger<LiveNotifier> logger)
{
    /// <summary>A stalled connection may not hold up the request of the person who made the change.</summary>
    private static readonly TimeSpan SendTimeout = TimeSpan.FromSeconds(2);

    public Task DocumentChangedAsync(Guid documentId, long sequence) =>
        SendAsync(documentId, () => hub.Clients.Clients(connections.FindSubscribers(documentId)).DocumentChanged(new DocumentChangedMessage(documentId, sequence)));

    /// <summary>Tells one user's devices that their access to a document was granted.</summary>
    public Task AccessGrantedAsync(Guid documentId, Guid userId) => SendAccessChangedAsync(documentId, [userId]);

    /// <summary>Stops delivery to a removed member first, then tells their devices about it.</summary>
    public Task AccessRevokedAsync(Guid documentId, Guid userId) => RevokeAsync(documentId, [userId]);

    public Task DocumentDeletedAsync(Guid documentId, IReadOnlyCollection<Guid> memberIds) => RevokeAsync(documentId, memberIds);

    public void Disconnect(Guid userId) => connections.Abort(userId);

    private Task RevokeAsync(Guid documentId, IReadOnlyCollection<Guid> userIds)
    {
        connections.RemoveSubscriptions(documentId, userIds);
        return SendAccessChangedAsync(documentId, userIds);
    }

    private Task SendAccessChangedAsync(Guid documentId, IReadOnlyCollection<Guid> userIds) =>
        SendAsync(documentId, () => hub.Clients.Users(userIds.Select(id => id.ToString())).AccessChanged(new AccessChangedMessage(documentId)));

    private async Task SendAsync(Guid documentId, Func<Task> send)
    {
        try
        {
            await send().WaitAsync(SendTimeout);
        }
        catch (Exception exception)
        {
            LogFailed(exception, documentId);
        }
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "A live notification for document {DocumentId} could not be delivered; clients catch up by polling")]
    private partial void LogFailed(Exception exception, Guid documentId);
}
