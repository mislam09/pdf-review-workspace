using System.Collections.Concurrent;
using Microsoft.AspNetCore.SignalR.Client;
using PdfReviewWorkspace.Api.Live;

namespace PdfReviewWorkspace.Tests.Support;

/// <summary>A live connection that uses the session of an <see cref="ApiClient"/>, over a real WebSocket.</summary>
public sealed class LiveClient : IAsyncDisposable
{
    private readonly HubConnection connection;
    private readonly ConcurrentQueue<DocumentChangedMessage> documentChanges = [];
    private readonly ConcurrentQueue<Guid> accessChanges = [];

    private LiveClient(TestApp app, ApiClient? session, string? origin)
    {
        connection = new HubConnectionBuilder()
            .WithUrl(new Uri(app.BaseAddress, "/hubs/review"), options =>
            {
                if (session is not null)
                {
                    options.Cookies = session.Cookies;
                }

                if (origin is not null)
                {
                    options.Headers["Origin"] = origin;
                }
            })
            .Build();
        connection.On<DocumentChangedMessage>(nameof(IReviewClient.DocumentChanged), documentChanges.Enqueue);
        connection.On<AccessChangedMessage>(nameof(IReviewClient.AccessChanged), message => accessChanges.Enqueue(message.DocumentId));
    }

    public IReadOnlyCollection<DocumentChangedMessage> DocumentChanges => documentChanges;

    public IReadOnlyCollection<Guid> AccessChanges => accessChanges;

    public bool IsConnected => connection.State == HubConnectionState.Connected;

    public static async Task<LiveClient> ConnectAsync(TestApp app, ApiClient? session, string? origin = null)
    {
        var client = new LiveClient(app, session, origin);
        await client.connection.StartAsync(TestContext.Current.CancellationToken);
        return client;
    }

    public Task<bool> SubscribeAsync(Guid documentId) =>
        connection.InvokeAsync<bool>("Subscribe", documentId, TestContext.Current.CancellationToken);

    public Task UnsubscribeAsync(Guid documentId) =>
        connection.InvokeAsync("Unsubscribe", documentId, TestContext.Current.CancellationToken);

    public Task ReceivesAsync(Guid documentId, long sequence) =>
        Eventually.TrueAsync(() => documentChanges.Contains(new DocumentChangedMessage(documentId, sequence)));

    public Task LosesOrGainsAccessAsync(Guid documentId) => Eventually.TrueAsync(() => accessChanges.Contains(documentId));

    public ValueTask DisposeAsync() => connection.DisposeAsync();
}
