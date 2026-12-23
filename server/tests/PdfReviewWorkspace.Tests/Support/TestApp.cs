using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace PdfReviewWorkspace.Tests.Support;

/// <summary>
/// The complete application on its own database and storage directory. Nothing in it is replaced
/// except the clock, which tests can move forward.
/// </summary>
public class TestApp(PostgresServer postgres) : IAsyncLifetime
{
    private readonly Dictionary<string, string> settings = new()
    {
        // Tests send far more requests than a person would. RateLimitTests sets its own limits.
        ["RateLimits:Auth:Requests"] = "100000",
        ["RateLimits:Uploads:Requests"] = "100000",
        ["RateLimits:Operations:Requests"] = "100000",
        ["RateLimits:Reads:Requests"] = "100000",
        ["RateLimits:Invitations:Requests"] = "100000",
        ["RateLimits:ConcurrentUploads"] = "100",
        ["PdfInspection:MaxConcurrent"] = "4",
    };

    private Factory? factory;

    public TestClock Clock { get; } = new();

    public TestLog Log { get; } = new();

    public string DataPath { get; } = Directory.CreateTempSubdirectory("prw-test-").FullName;

    public string FilesPath => Path.Combine(DataPath, "files", "documents");

    public string UploadsPath => Path.Combine(DataPath, "files", "uploads");

    public string ConnectionString { get; private set; } = "";

    public IServiceProvider Services => Host.Services;

    public Uri BaseAddress => Host.ClientOptions.BaseAddress;

    /// <summary>True for a real web server on a free loopback port instead of the in-memory one.</summary>
    protected virtual bool UsesKestrel => false;

    private Factory Host => factory ?? throw new InvalidOperationException("The application has not been started.");

    /// <summary>Starts an application with settings of its own. Test classes that need none use this type as a class fixture.</summary>
    public static Task<TestApp> StartAsync(PostgresServer postgres, params (string Key, string Value)[] settings) =>
        StartAsync(new TestApp(postgres), settings);

    public static async Task<TestApp> StartAsync(TestApp app, params (string Key, string Value)[] settings)
    {
        foreach (var (key, value) in settings)
        {
            app.settings[key] = value;
        }

        try
        {
            await app.InitializeAsync();
            return app;
        }
        catch
        {
            await app.DisposeAsync();
            throw;
        }
    }

    public async ValueTask InitializeAsync()
    {
        ConnectionString = await postgres.CreateDatabaseAsync();
        Start();
    }

    /// <summary>Stops the application and starts it again on the same database and files.</summary>
    public async Task RestartAsync()
    {
        await Host.DisposeAsync();
        Start();
    }

    public async ValueTask DisposeAsync()
    {
        if (factory is not null)
        {
            await factory.DisposeAsync();
        }

        NpgsqlConnection.ClearPool(new NpgsqlConnection(ConnectionString));
        Directory.Delete(DataPath, recursive: true);
        GC.SuppressFinalize(this);
    }

    public ApiClient CreateClient(Uri? address = null) => new(this, address ?? BaseAddress);

    /// <summary>The way to the server, without cookies and without following redirects.</summary>
    public HttpMessageHandler CreateHandler() =>
        UsesKestrel
            // Never send a large body without the server's go-ahead, however long a busy machine takes to give it.
            ? new SocketsHttpHandler { UseCookies = false, AllowAutoRedirect = false, Expect100ContinueTimeout = Timeout.InfiniteTimeSpan }
            : Host.Server.CreateHandler();

    public IReadOnlyList<string> ListStoredFiles() => [.. Directory.GetFiles(FilesPath).Select(path => Path.GetFileName(path)).Order()];

    public IReadOnlyList<string> ListUnfinishedUploads() => Directory.GetFiles(UploadsPath);

    /// <summary>
    /// Makes every insert into a table fail, either right away or only when the transaction commits.
    /// The latter is how a broken connection or a full disk shows up.
    /// </summary>
    public Task BreakInsertsAsync(string table, bool atCommit = false) => ExecuteSqlAsync(
        $"""
        CREATE OR REPLACE FUNCTION fail_on_purpose() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'failure injected by a test'; END $$;
        CREATE CONSTRAINT TRIGGER break_inserts AFTER INSERT ON {table}
            DEFERRABLE INITIALLY {(atCommit ? "DEFERRED" : "IMMEDIATE")} FOR EACH ROW EXECUTE FUNCTION fail_on_purpose();
        """);

    public Task RepairInsertsAsync(string table) => ExecuteSqlAsync($"DROP TRIGGER break_inserts ON {table}");

    /// <summary>Keeps every insert into a table open for a moment, so that requests which could interfere with each other do.</summary>
    public Task SlowDownInsertsAsync(string table) => ExecuteSqlAsync(
        $"""
        CREATE FUNCTION wait_a_moment() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.3); RETURN NEW; END $$;
        CREATE TRIGGER slow_down_inserts BEFORE INSERT ON {table} FOR EACH ROW EXECUTE FUNCTION wait_a_moment();
        """);

    /// <summary>Runs SQL directly against the application's database.</summary>
    public async Task ExecuteSqlAsync(string sql)
    {
        await using var connection = new NpgsqlConnection(ConnectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync();
    }

    public async Task<T> QuerySqlAsync<T>(string sql)
    {
        await using var connection = new NpgsqlConnection(ConnectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand(sql, connection);
        return (T)(await command.ExecuteScalarAsync())!;
    }

    private void Start()
    {
        factory = new Factory(this);
        if (UsesKestrel)
        {
            factory.UseKestrel(0);
        }

        factory.StartServer();
    }

    private sealed class Factory(TestApp app) : WebApplicationFactory<Program>
    {
        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.UseEnvironment("Production");
            builder.UseSetting("ConnectionStrings:Default", app.ConnectionString);
            builder.UseSetting("Storage:RootPath", Path.Combine(app.DataPath, "files"));
            builder.UseSetting("Storage:KeysPath", Path.Combine(app.DataPath, "keys"));
            foreach (var (key, value) in app.settings)
            {
                builder.UseSetting(key, value);
            }

            builder.ConfigureTestServices(services => services.AddSingleton<TimeProvider>(app.Clock));
            builder.ConfigureLogging(logging =>
            {
                logging.ClearProviders();
                logging.AddProvider(app.Log);
            });
        }
    }
}

/// <summary>For behavior the in-memory server does not have: WebSockets, body size limits and client addresses.</summary>
public sealed class KestrelTestApp(PostgresServer postgres) : TestApp(postgres)
{
    protected override bool UsesKestrel => true;
}
