using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace PdfReviewWorkspace.Api.Persistence;

/// <summary>Applies pending schema migrations.</summary>
public static partial class DatabaseMigrator
{
    /// <summary>Any constant works, as long as nothing else in this database uses it for an advisory lock.</summary>
    private const long LockKey = 0x5052_575F_4D49_4752;

    /// <summary>
    /// Two servers starting at once must not both change the schema. An advisory lock makes the
    /// second one wait, and it is released by PostgreSQL itself if the first one dies.
    /// </summary>
    public static async Task MigrateAsync(IServiceProvider services, CancellationToken cancellationToken = default)
    {
        var logger = services.GetRequiredService<ILoggerFactory>().CreateLogger(typeof(DatabaseMigrator).FullName!);
        await using var db = await services.GetRequiredService<IDbContextFactory<AppDbContext>>().CreateDbContextAsync(cancellationToken);

        // The lock belongs to the connection. Opening it here makes EF use this same one for the migrations.
        await db.Database.OpenConnectionAsync(cancellationToken);
        try
        {
            await db.Database.ExecuteSqlAsync($"SELECT pg_advisory_lock({LockKey})", cancellationToken);
            // Without this, the check for pending migrations logs a missing-table error on the very first start.
            await db.GetService<IHistoryRepository>().CreateIfNotExistsAsync(cancellationToken);
            var pending = (await db.Database.GetPendingMigrationsAsync(cancellationToken)).ToList();
            if (pending.Count > 0)
            {
                await db.Database.MigrateAsync(cancellationToken);
                LogApplied(logger, pending.Count, pending[^1]);
            }

            await db.Database.ExecuteSqlAsync($"SELECT pg_advisory_unlock({LockKey})", cancellationToken);
        }
        finally
        {
            await db.Database.CloseConnectionAsync();
        }
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "Applied {Count} database migrations, now at {Latest}")]
    private static partial void LogApplied(ILogger logger, int count, string latest);
}
