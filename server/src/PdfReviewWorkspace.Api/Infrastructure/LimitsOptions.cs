using System.ComponentModel.DataAnnotations;

namespace PdfReviewWorkspace.Api.Infrastructure;

/// <summary>Size limits enforced by the server and reported to clients with the session.</summary>
public sealed class LimitsOptions
{
    public const string Section = "Limits";

    /// <summary>Largest accepted PDF.</summary>
    [Range(1, 1L << 30)]
    public long MaxFileBytes { get; init; } = 25 * 1024 * 1024;

    [Range(1, 10_000)]
    public int MaxPages { get; init; } = 250;

    /// <summary>Live marks plus live replies in one document. Deleted ones do not count.</summary>
    [Range(1, 100_000)]
    public int MaxEntitiesPerDocument { get; init; } = 10_000;

    [Range(1, 1_000)]
    public int MaxOperationsPerBatch { get; init; } = 100;

    /// <summary>Total size of the PDFs one account may own.</summary>
    [Range(1, long.MaxValue)]
    public long StorageBytesPerUser { get; init; } = 250 * 1024 * 1024;

    /// <summary>Number of documents one account may own. Documents shared by others do not count.</summary>
    [Range(1, 100_000)]
    public int DocumentsPerUser { get; init; } = 20;
}
