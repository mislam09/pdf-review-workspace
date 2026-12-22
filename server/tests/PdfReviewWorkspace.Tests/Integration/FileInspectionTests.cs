using System.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Documents.Inspection;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Tests.Support;

namespace PdfReviewWorkspace.Tests.Integration;

/// <summary>Limits on checking uploads, and the job that removes what failed uploads leave behind.</summary>
public sealed class FileInspectionTests(PostgresServer postgres)
{
    [Fact]
    public async Task InspectionThatTakesTooLongIsStoppedAndSlotsAreLimited()
    {
        await using var app = await TestApp.StartAsync(postgres, ("PdfInspection:MaxConcurrent", "1"), ("PdfInspection:TimeLimit", "00:00:01"));
        var runner = app.Services.GetRequiredService<PdfInspectionRunner>();
        // Reading from a pipe that nobody writes to never finishes, unlike any fixture could guarantee.
        var pipe = Path.Combine(app.DataPath, "pipe");
        using (var mkfifo = Process.Start("mkfifo", [pipe]))
        {
            await mkfifo.WaitForExitAsync(TestContext.Current.CancellationToken);
        }

        var inspections = Enumerable.Range(0, 3)
            .Select(_ => Record.ExceptionAsync(async () => Assert.Equal(PdfVerdict.Invalid, (await runner.InspectAsync(pipe, 250, TestContext.Current.CancellationToken)).Verdict)).AsTask())
            .ToList();
        var errors = await Task.WhenAll(inspections);

        // The first one holds the only slot for the whole time limit. At most one of the other two can follow it.
        Assert.Null(errors[0]);
        Assert.Contains(errors, error => error is ApiException { Problem.Code: "rate_limited" });
        Assert.All(errors, error => Assert.True(error is null or ApiException { Problem.Code: "rate_limited" }));
        Assert.Contains(app.Log.Lines, line => line.Contains("PDF inspection exceeded", StringComparison.Ordinal));

        // The slot is free again afterwards: the next inspection gets it instead of being turned away.
        Assert.Equal(PdfVerdict.Invalid, (await runner.InspectAsync(pipe, 250, TestContext.Current.CancellationToken)).Verdict);
    }

    [Fact]
    public async Task CleanupRemovesOnlyOldFilesThatNothingRefersTo()
    {
        await using var app = await TestApp.StartAsync(postgres, ("Storage:OrphanMinimumAge", "02:00:00"));
        using var client = await app.CreateClient().RegisterAsync();
        var document = await client.PublishAsync();
        var published = Path.Combine(app.FilesPath, $"{document.Id}.pdf");
        var orphan = Create(app.FilesPath, $"{Guid.NewGuid()}.pdf", hoursOld: 3);
        var recent = Create(app.FilesPath, $"{Guid.NewGuid()}.pdf", hoursOld: 1);
        var foreign = Create(app.FilesPath, "README.txt", hoursOld: 1000);
        var abandoned = Create(app.UploadsPath, $"{Guid.NewGuid():N}.upload", hoursOld: 3);
        var running = Create(app.UploadsPath, $"{Guid.NewGuid():N}.upload", hoursOld: 1);
        File.SetLastWriteTimeUtc(published, DateTime.UtcNow.AddHours(-1000));
        var cleaner = app.Services.GetRequiredService<OrphanFileCleaner>();

        Assert.Equal(2, await cleaner.CleanAsync(TestContext.Current.CancellationToken));

        Assert.Equal((false, false), (File.Exists(orphan), File.Exists(abandoned)));
        Assert.All([published, recent, foreign, running], path => Assert.True(File.Exists(path), path));

        app.Clock.Advance(TimeSpan.FromHours(2));
        Assert.Equal(2, await cleaner.CleanAsync(TestContext.Current.CancellationToken));
        Assert.All([published, foreign], path => Assert.True(File.Exists(path), path));
    }

    private static string Create(string directory, string name, int hoursOld)
    {
        var path = Path.Combine(directory, name);
        File.WriteAllText(path, "content");
        File.SetLastWriteTimeUtc(path, DateTime.UtcNow.AddHours(-hoursOld));
        return path;
    }
}
