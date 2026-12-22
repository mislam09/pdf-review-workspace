using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using PdfReviewWorkspace.Api.Persistence;

namespace PdfReviewWorkspace.Api.Documents;

/// <summary>
/// Removes files that an interrupted upload or deletion left behind. Only files older than a safe
/// age are considered, and a stored PDF is only removed when no document refers to it.
/// </summary>
public sealed partial class OrphanFileCleaner(
    IDbContextFactory<AppDbContext> contexts,
    DocumentStorage storage,
    IOptions<StorageOptions> options,
    TimeProvider clock,
    ILogger<OrphanFileCleaner> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(options.Value.CleanupInterval, clock);
        try
        {
            do
            {
                await TryCleanAsync(stoppingToken);
            }
            while (await timer.WaitForNextTickAsync(stoppingToken));
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // The server is shutting down.
        }
    }

    /// <summary>Runs one cleanup and returns the number of files removed.</summary>
    public async Task<int> CleanAsync(CancellationToken cancellationToken)
    {
        var limit = clock.GetUtcNow() - options.Value.OrphanMinimumAge;
        var removedUploads = storage.DeleteUploadsBefore(limit);

        // Listing files before asking the database matters: a document deleted in between is then
        // cleaned up next time, and one created in between is too young to be in the list.
        var stored = storage.FindStoredBefore(limit);
        await using var db = await contexts.CreateDbContextAsync(cancellationToken);
        var referenced = await db.Documents
            .Where(document => stored.Contains(document.Id))
            .Select(document => document.Id)
            .ToHashSetAsync(cancellationToken);
        var orphans = stored.Where(id => !referenced.Contains(id)).ToList();
        orphans.ForEach(storage.Delete);

        if (removedUploads + orphans.Count > 0)
        {
            LogRemoved(removedUploads, orphans.Count);
        }

        return removedUploads + orphans.Count;
    }

    private async Task TryCleanAsync(CancellationToken cancellationToken)
    {
        try
        {
            await CleanAsync(cancellationToken);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            // A failed run must not end the service. The next one sees the same files again.
            LogFailed(exception);
        }
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "Cleanup removed {UploadCount} unfinished uploads and {DocumentCount} unreferenced files")]
    private partial void LogRemoved(int uploadCount, int documentCount);

    [LoggerMessage(Level = LogLevel.Error, Message = "Cleanup of leftover files failed; it will run again later")]
    private partial void LogFailed(Exception exception);
}
