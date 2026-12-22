using Npgsql;
using Testcontainers.PostgreSql;

[assembly: AssemblyFixture(typeof(PdfReviewWorkspace.Tests.Support.PostgresServer))]

namespace PdfReviewWorkspace.Tests.Support;

/// <summary>One real PostgreSQL container for the whole run. Every application under test gets its own database in it.</summary>
public sealed class PostgresServer : IAsyncLifetime
{
    private readonly PostgreSqlContainer container = new PostgreSqlBuilder("postgres:17-alpine")
        // Test classes run in parallel, each with its own connection pool.
        .WithCommand("-c", "max_connections=500", "-c", "fsync=off")
        .Build();

    public async ValueTask InitializeAsync() => await container.StartAsync();

    public ValueTask DisposeAsync() => container.DisposeAsync();

    public async Task<string> CreateDatabaseAsync()
    {
        var name = $"test_{Guid.NewGuid():N}";
        await using var connection = new NpgsqlConnection(container.GetConnectionString());
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand($"CREATE DATABASE {name}", connection);
        await command.ExecuteNonQueryAsync();
        return new NpgsqlConnectionStringBuilder(container.GetConnectionString()) { Database = name, MaxPoolSize = 40 }.ConnectionString;
    }
}
