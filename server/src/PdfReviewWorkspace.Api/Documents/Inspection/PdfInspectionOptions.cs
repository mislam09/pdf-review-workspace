using System.ComponentModel.DataAnnotations;

namespace PdfReviewWorkspace.Api.Documents.Inspection;

/// <summary>Resources that checking one uploaded PDF may use.</summary>
public sealed class PdfInspectionOptions
{
    public const string Section = "PdfInspection";

    /// <summary>Files checked at the same time. Further uploads wait for a free slot.</summary>
    [Range(1, 64)]
    public int MaxConcurrent { get; init; } = 2;

    /// <summary>Time limit for one file, and also for waiting for a slot.</summary>
    [Range(typeof(TimeSpan), "00:00:00.001", "00:10:00")]
    public TimeSpan TimeLimit { get; init; } = TimeSpan.FromSeconds(20);

    /// <summary>Managed heap limit for one file.</summary>
    [Range(64, 8192)]
    public int MemoryLimitMegabytes { get; init; } = 512;
}
