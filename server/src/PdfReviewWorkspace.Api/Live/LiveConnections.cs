namespace PdfReviewWorkspace.Api.Live;

/// <summary>
/// Which open connection belongs to whom and which documents it follows. SignalR groups cannot be
/// queried or cleared per user, and losing access has to stop delivery at once, so the application
/// keeps its own list. It lives in memory: one server process handles all connections.
/// </summary>
public sealed class LiveConnections
{
    private readonly Lock gate = new();
    private readonly Dictionary<string, Connection> connections = [];

    public void Add(string connectionId, Guid userId, Action abort)
    {
        lock (gate)
        {
            connections[connectionId] = new Connection(userId, abort);
        }
    }

    public void Remove(string connectionId)
    {
        lock (gate)
        {
            connections.Remove(connectionId);
        }
    }

    /// <summary>
    /// First half of subscribing: registers interest without delivering anything yet. The caller
    /// then checks membership and calls <see cref="ConfirmSubscription"/>. A member removed between
    /// the two steps is caught either by that check or by <see cref="RemoveSubscriptions"/>.
    /// </summary>
    public void BeginSubscription(string connectionId, Guid documentId)
    {
        lock (gate)
        {
            if (connections.TryGetValue(connectionId, out var connection))
            {
                connection.Documents.TryAdd(documentId, false);
            }
        }
    }

    /// <summary>Starts delivery. Returns false when access was taken away since <see cref="BeginSubscription"/>.</summary>
    public bool ConfirmSubscription(string connectionId, Guid documentId)
    {
        lock (gate)
        {
            if (!connections.TryGetValue(connectionId, out var connection) || !connection.Documents.ContainsKey(documentId))
            {
                return false;
            }

            connection.Documents[documentId] = true;
            return true;
        }
    }

    public void EndSubscription(string connectionId, Guid documentId)
    {
        lock (gate)
        {
            if (connections.TryGetValue(connectionId, out var connection))
            {
                connection.Documents.Remove(documentId);
            }
        }
    }

    /// <summary>Stops delivery of one document to every connection of the given users.</summary>
    public void RemoveSubscriptions(Guid documentId, IReadOnlyCollection<Guid> userIds)
    {
        lock (gate)
        {
            foreach (var connection in connections.Values.Where(connection => userIds.Contains(connection.UserId)))
            {
                connection.Documents.Remove(documentId);
            }
        }
    }

    public IReadOnlyList<string> FindSubscribers(Guid documentId)
    {
        lock (gate)
        {
            return [.. connections.Where(entry => entry.Value.Documents.GetValueOrDefault(documentId)).Select(entry => entry.Key)];
        }
    }

    /// <summary>Closes every connection of a user, for example after signing out.</summary>
    public void Abort(Guid userId)
    {
        List<Action> aborts;
        lock (gate)
        {
            aborts = [.. connections.Values.Where(connection => connection.UserId == userId).Select(connection => connection.Abort)];
        }

        // Outside the lock, because closing a connection calls back into Remove.
        aborts.ForEach(abort => abort());
    }

    private sealed record Connection(Guid UserId, Action Abort)
    {
        /// <summary>Followed documents. The value turns true once membership has been confirmed.</summary>
        public Dictionary<Guid, bool> Documents { get; } = [];
    }
}
