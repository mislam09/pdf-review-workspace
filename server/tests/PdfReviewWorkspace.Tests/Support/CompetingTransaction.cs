using Npgsql;

namespace PdfReviewWorkspace.Tests.Support;

/// <summary>
/// A transaction that got to a document first and holds its lock. A request sent meanwhile has to
/// wait, and must then decide by what this transaction left behind, not by what it saw before waiting.
/// </summary>
public sealed class CompetingTransaction : IAsyncDisposable
{
    private readonly TestApp app;
    private readonly NpgsqlConnection connection;
    private readonly NpgsqlTransaction transaction;

    private CompetingTransaction(TestApp app, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        this.app = app;
        this.connection = connection;
        this.transaction = transaction;
    }

    public static async Task<CompetingTransaction> LockAsync(TestApp app, Guid documentId)
    {
        var connection = new NpgsqlConnection(app.ConnectionString);
        await connection.OpenAsync(TestContext.Current.CancellationToken);
        var competing = new CompetingTransaction(app, connection, await connection.BeginTransactionAsync(TestContext.Current.CancellationToken));
        await competing.ExecuteAsync($"SELECT 1 FROM documents WHERE id = '{documentId}' FOR UPDATE");
        return competing;
    }

    /// <summary>Makes a change and commits it once a request is waiting for the lock.</summary>
    public async Task CommitWhileSomeoneWaitsAsync(string sql)
    {
        await Eventually.TrueAsync(async () => await app.QuerySqlAsync<long>(
            "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'") > 0);
        await ExecuteAsync(sql);
        await transaction.CommitAsync(TestContext.Current.CancellationToken);
    }

    public async ValueTask DisposeAsync()
    {
        await transaction.DisposeAsync();
        await connection.DisposeAsync();
    }

    private async Task ExecuteAsync(string sql)
    {
        await using var command = new NpgsqlCommand(sql, connection, transaction);
        await command.ExecuteNonQueryAsync(TestContext.Current.CancellationToken);
    }
}
