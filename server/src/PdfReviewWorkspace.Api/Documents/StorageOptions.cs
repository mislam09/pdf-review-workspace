using System.ComponentModel.DataAnnotations;

namespace PdfReviewWorkspace.Api.Documents;

/// <summary>Where the server keeps files. Relative paths start at the application's content root.</summary>
public sealed class StorageOptions
{
    public const string Section = "Storage";

    /// <summary>Directory for uploaded PDFs. It must be on persistent storage and must not be served by a web server.</summary>
    [Required]
    public string RootPath { get; set; } = "";

    /// <summary>Directory for the keys that encrypt session cookies. Losing it signs everyone out.</summary>
    [Required]
    public string KeysPath { get; set; } = "";

    /// <summary>How often leftovers of failed uploads are looked for.</summary>
    [Range(typeof(TimeSpan), "00:00:01", "7.00:00:00")]
    public TimeSpan CleanupInterval { get; set; } = TimeSpan.FromHours(1);

    /// <summary>
    /// Files younger than this are never cleaned up, because they may belong to an upload that is
    /// still running. It has to be longer than any upload can take.
    /// </summary>
    [Range(typeof(TimeSpan), "00:01:00", "365.00:00:00")]
    public TimeSpan OrphanMinimumAge { get; set; } = TimeSpan.FromHours(6);

    public StorageOptions ResolvePaths(string contentRoot)
    {
        RootPath = string.IsNullOrWhiteSpace(RootPath) ? "" : Path.GetFullPath(RootPath, contentRoot);
        KeysPath = string.IsNullOrWhiteSpace(KeysPath) ? "" : Path.GetFullPath(KeysPath, contentRoot);
        return this;
    }
}
