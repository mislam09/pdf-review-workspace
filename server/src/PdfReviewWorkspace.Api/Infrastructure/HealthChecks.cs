using Microsoft.AspNetCore.Diagnostics.HealthChecks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Persistence;

namespace PdfReviewWorkspace.Api.Infrastructure;

/// <summary>
/// /health/live answers as long as the process runs. /health/ready also needs the database and a
/// writable storage directory, because without either of them no request can succeed.
/// </summary>
public static class HealthChecks
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(5);

    public static IServiceCollection AddServerHealthChecks(this IServiceCollection services)
    {
        services.AddHealthChecks()
            .AddCheck<DatabaseCheck>("database", timeout: Timeout)
            .AddCheck<StorageCheck>("storage", timeout: Timeout);
        return services;
    }

    public static void MapServerHealthChecks(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapHealthChecks("/health/live", new HealthCheckOptions { Predicate = _ => false, ResponseWriter = WriteStatusAsync }).AllowAnonymous();
        endpoints.MapHealthChecks("/health/ready", new HealthCheckOptions { ResponseWriter = WriteStatusAsync }).AllowAnonymous();
    }

    /// <summary>The endpoints are public, so they name the failing part at most. The reason is in the log.</summary>
    private static Task WriteStatusAsync(HttpContext context, HealthReport report) =>
        context.Response.WriteAsJsonAsync(new
        {
            Status = report.Status == HealthStatus.Healthy ? "healthy" : "unhealthy",
            Checks = report.Entries.ToDictionary(entry => entry.Key, entry => entry.Value.Status == HealthStatus.Healthy ? "healthy" : "unhealthy"),
        });

    private sealed class DatabaseCheck(IDbContextFactory<AppDbContext> contexts) : IHealthCheck
    {
        public async Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken cancellationToken = default)
        {
            await using var db = await contexts.CreateDbContextAsync(cancellationToken);
            await db.Database.ExecuteSqlAsync($"SELECT 1", cancellationToken);
            return HealthCheckResult.Healthy();
        }
    }

    private sealed class StorageCheck(DocumentStorage storage) : IHealthCheck
    {
        public Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken cancellationToken = default)
        {
            storage.VerifyWritable();
            return Task.FromResult(HealthCheckResult.Healthy());
        }
    }
}
