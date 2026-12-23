using System.Net;
using System.Runtime.Versioning;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using PdfReviewWorkspace.Api.Auth;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Persistence;
using PdfReviewWorkspace.Tests.Support;

namespace PdfReviewWorkspace.Tests.Integration;

public sealed class PersistenceTests(PostgresServer postgres)
{
    [Fact]
    public async Task EmptyDatabaseIsMigratedOnceEvenWhenServersStartTogether()
    {
        await using var app = await TestApp.StartAsync(postgres, ("Database:MigrateOnStartup", "false"));
        Assert.Equal(0, await CountTablesAsync());

        await Task.WhenAll(Enumerable.Range(0, 5).Select(_ => DatabaseMigrator.MigrateAsync(app.Services, TestContext.Current.CancellationToken)));

        Assert.Equal(13, await CountTablesAsync());
        Assert.Single(app.Log.Lines, line => line.Contains("Applied", StringComparison.Ordinal));
        using var client = await app.CreateClient().RegisterAsync();
        await client.PublishAsync();

        Task<long> CountTablesAsync() => app.QuerySqlAsync<long>("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'");
    }

    [Fact]
    public async Task FirstStartCreatesTheSchemaOfTheModelWithoutErrors()
    {
        await using var app = await TestApp.StartAsync(postgres);
        Assert.DoesNotContain(app.Log.Lines, line => line.StartsWith("Error", StringComparison.Ordinal));
        await using var db = await app.Services.GetRequiredService<IDbContextFactory<AppDbContext>>().CreateDbContextAsync(TestContext.Current.CancellationToken);

        Assert.False(db.Database.HasPendingModelChanges());
        Assert.Empty(await db.Database.GetPendingMigrationsAsync(TestContext.Current.CancellationToken));
        // The columns of EF's own history table have fixed names.
        Assert.Equal(0, await app.QuerySqlAsync<long>(
            """
            SELECT count(*) FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name <> 'schema_migrations' AND (table_name <> lower(table_name) OR column_name <> lower(column_name))
            """));
    }

    [Fact]
    public async Task DatabaseItselfRefusesDuplicatesAndDanglingRows()
    {
        await using var app = await TestApp.StartAsync(postgres);
        var shared = await SharedDocument.CreateAsync(app);
        var note = TestOperation.Note();
        await shared.Reviewer.ApplyAsync(shared.Id, note);

        await RefusesAsync("INSERT INTO document_members SELECT * FROM document_members LIMIT 1", PostgresErrorCodes.UniqueViolation);
        await RefusesAsync("INSERT INTO operation_receipts SELECT * FROM operation_receipts", PostgresErrorCodes.UniqueViolation);
        await RefusesAsync("INSERT INTO changes SELECT * FROM changes", PostgresErrorCodes.UniqueViolation);
        await RefusesAsync("INSERT INTO annotations SELECT * FROM annotations", PostgresErrorCodes.UniqueViolation);
        await RefusesAsync(CopyWithNewId("invitations"), PostgresErrorCodes.UniqueViolation);
        await RefusesAsync(CopyWithNewId("documents"), PostgresErrorCodes.UniqueViolation);
        await RefusesAsync($"UPDATE document_members SET user_id = '{Guid.NewGuid()}' WHERE user_id = '{shared.Viewer.User.Id}'", PostgresErrorCodes.ForeignKeyViolation);
        await RefusesAsync($"UPDATE annotations SET author_id = '{Guid.NewGuid()}'", PostgresErrorCodes.ForeignKeyViolation);
        await RefusesAsync($"UPDATE changes SET document_id = '{Guid.NewGuid()}'", PostgresErrorCodes.ForeignKeyViolation);

        async Task RefusesAsync(string sql, string errorCode) =>
            Assert.Equal((sql, errorCode), (sql, (await Assert.ThrowsAsync<PostgresException>(() => app.ExecuteSqlAsync(sql))).SqlState));

        static string CopyWithNewId(string table) =>
            $"INSERT INTO {table} SELECT (jsonb_populate_record(t, jsonb_build_object('id', gen_random_uuid()))).* FROM {table} t LIMIT 1";
    }

    [Fact]
    public async Task RestartKeepsSessionsFilesAndReviewData()
    {
        await using var app = await TestApp.StartAsync(postgres);
        var pdf = RepositoryFiles.ReadPdf("text-mixed-sizes.pdf");
        using var client = await app.CreateClient().RegisterAsync();
        var document = await client.PublishAsync();
        var operation = TestOperation.Note(body: "Survives");
        await client.ApplyAsync(document.Id, operation);
        var before = await client.GetSnapshotAsync(document.Id);
        var token = await client.GetCsrfTokenAsync();

        await app.RestartAsync();
        using var returning = app.CreateClient();
        returning.Cookies.Add(client.Cookies.GetAllCookies());

        Assert.True((await returning.GetAsync<SessionResponse>("/api/auth/session")).Authenticated);
        var after = await returning.GetSnapshotAsync(document.Id);
        Assert.Equal((before.Document, before.Sequence), (after.Document, after.Sequence));
        Assert.Equal(before.Annotations, after.Annotations);
        Assert.Equal(pdf, await (await returning.GetAsync($"/api/documents/{document.Id}/file")).Content.ReadAsByteArrayAsync(TestContext.Current.CancellationToken));

        // A page that stayed open keeps working with the token it already has, and its retry is recognized.
        using var request = new HttpRequestMessage(HttpMethod.Post, $"/api/documents/{document.Id}/operations")
        {
            Content = System.Net.Http.Json.JsonContent.Create(new { operations = new[] { operation } }, options: Api.Infrastructure.ApiJson.Options),
        };
        request.Headers.Add("X-CSRF-TOKEN", token);
        var response = await returning.SendRawAsync(request);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True((await ApiClient.ReadAsync<Api.Review.OperationsResponse>(response)).OnlyResult().Replayed);
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public async Task StoredFilesAreReadableOnlyByTheServerAccount()
    {
        await using var app = await TestApp.StartAsync(postgres);
        using var client = await app.CreateClient().RegisterAsync();
        var document = await client.PublishAsync();

        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(Path.Combine(app.FilesPath, $"{document.Id}.pdf")));
        const UnixFileMode ownerOnly = UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute;
        Assert.All([app.FilesPath, app.UploadsPath, Path.Combine(app.DataPath, "keys")], path => Assert.Equal((path, ownerOnly), (path, File.GetUnixFileMode(path))));
    }
}
