using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;
using PdfReviewWorkspace.Api.Auth;
using PdfReviewWorkspace.Api.Documents;

namespace PdfReviewWorkspace.Api.Live;

public sealed record DocumentChangedMessage(Guid DocumentId, long Sequence);

public sealed record AccessChangedMessage(Guid DocumentId);

/// <summary>Messages the server pushes. They only say that something changed; clients fetch the content over REST.</summary>
public interface IReviewClient
{
    Task DocumentChanged(DocumentChangedMessage message);

    Task AccessChanged(AccessChangedMessage message);
}

/// <summary>Lets a signed-in client follow the documents it has open.</summary>
[Authorize]
public sealed class ReviewHub(LiveConnections connections, UserSessions sessions, DocumentAccess access) : Hub<IReviewClient>
{
    public override async Task OnConnectedAsync()
    {
        connections.Add(Context.ConnectionId, Context.User!.GetUserId(), Context.Abort);
        // Signing out closes the connections in the list. One that was not in it yet notices here.
        // Not cancelled when the connection closes, because SignalR would log that as an error.
        if (!await sessions.ContinueAsync(Context.User!, CancellationToken.None))
        {
            Context.Abort();
        }

        await base.OnConnectedAsync();
    }

    public override Task OnDisconnectedAsync(Exception? exception)
    {
        connections.Remove(Context.ConnectionId);
        return base.OnDisconnectedAsync(exception);
    }

    /// <summary>Starts notifications for a document. Returns false when the user is not a member.</summary>
    public async Task<bool> Subscribe(Guid documentId)
    {
        connections.BeginSubscription(Context.ConnectionId, documentId);
        if (await access.FindRoleAsync(documentId, Context.User!.GetUserId(), Context.ConnectionAborted) is null)
        {
            connections.EndSubscription(Context.ConnectionId, documentId);
            return false;
        }

        return connections.ConfirmSubscription(Context.ConnectionId, documentId);
    }

    public Task Unsubscribe(Guid documentId)
    {
        connections.EndSubscription(Context.ConnectionId, documentId);
        return Task.CompletedTask;
    }
}
