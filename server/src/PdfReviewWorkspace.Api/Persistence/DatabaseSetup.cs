using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace PdfReviewWorkspace.Api.Persistence;

public sealed class DatabaseOptions
{
    public const string Section = "Database";

    /// <summary>Name of the entry under ConnectionStrings that holds the PostgreSQL connection string.</summary>
    public const string ConnectionStringName = "Default";

    /// <summary>
    /// Bring the schema up to date when the server starts. Switch it off when migrations are
    /// applied separately, for example with a database account that has more rights.
    /// </summary>
    public bool MigrateOnStartup { get; init; } = true;
}

public static class DatabaseSetup
{
    public static IServiceCollection AddDatabase(this IServiceCollection services, IConfiguration configuration)
    {
        var connectionString = configuration.GetConnectionString(DatabaseOptions.ConnectionStringName);
        if (string.IsNullOrWhiteSpace(connectionString))
        {
            throw new InvalidOperationException(
                "No database is configured. Set the environment variable ConnectionStrings__Default to a PostgreSQL connection string.");
        }

        // The factory also registers AppDbContext itself, one instance per request.
        return services.AddDbContextFactory<AppDbContext>(options => options
            .UseNpgsql(connectionString, npgsql => npgsql.MigrationsHistoryTable("schema_migrations"))
            // AppDbContext leaves out Identity's e-mail columns on purpose; EF would warn about it on every start.
            .ConfigureWarnings(warnings => warnings.Ignore(CoreEventId.MappedPropertyIgnoredWarning)));
    }
}
