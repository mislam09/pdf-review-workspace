using PdfReviewWorkspace.Api.Infrastructure;

namespace PdfReviewWorkspace.Api.Documents;

/// <summary>Rules for document titles and original file names.</summary>
public static class DocumentNames
{
    public const int MaxTitleLength = 200;
    public const int MaxOriginalNameLength = 255;

    /// <summary>Returns the title without surrounding spaces and direction controls, or null when it is not acceptable.</summary>
    public static string? NormalizeTitle(string title)
    {
        var trimmed = PlainText.WithoutDirectionControls(title).Trim();
        return trimmed.Length is > 0 and <= MaxTitleLength && PlainText.IsSingleLine(trimmed) ? trimmed : null;
    }

    public static string TitleRule { get; } = $"Use 1 to {MaxTitleLength} characters on a single line.";

    /// <summary>
    /// Reduces a client's file name to its last path segment without control characters and
    /// direction controls, or returns null when nothing usable is left. The name is only shown and
    /// offered on download. The server never builds a path from it.
    /// </summary>
    public static string? NormalizeOriginalName(string name)
    {
        if (!PlainText.IsStorable(name))
        {
            return null;
        }

        var lastSegment = name[(name.LastIndexOfAny(['/', '\\']) + 1)..];
        var printable = string.Concat(PlainText.WithoutDirectionControls(lastSegment).Where(character => !char.IsControl(character))).Trim();
        return printable.Length is > 0 and <= MaxOriginalNameLength && printable.Trim('.').Length > 0 ? printable : null;
    }

    /// <summary>
    /// The name to save a download under. A PDF can be a valid HTML page or script at the same time,
    /// so a name such as "invoice.html" must not decide which program opens the file.
    /// </summary>
    public static string ToDownloadName(string originalName) =>
        originalName.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase) ? originalName : originalName + ".pdf";
}
