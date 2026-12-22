using PdfReviewWorkspace.Api.Infrastructure;

namespace PdfReviewWorkspace.Api.Documents;

/// <summary>Rules for document titles and original file names.</summary>
public static class DocumentNames
{
    public const int MaxTitleLength = 200;
    public const int MaxOriginalNameLength = 255;

    /// <summary>Returns the title without surrounding spaces, or null when it is not acceptable.</summary>
    public static string? NormalizeTitle(string title)
    {
        var trimmed = title.Trim();
        return trimmed.Length is > 0 and <= MaxTitleLength && PlainText.IsSingleLine(trimmed) ? trimmed : null;
    }

    public static string TitleRule { get; } = $"Use 1 to {MaxTitleLength} characters on a single line.";

    /// <summary>
    /// Reduces a client's file name to its last path segment without control characters, or returns
    /// null when nothing usable is left. The name is only shown and offered on download. The server
    /// never builds a path from it.
    /// </summary>
    public static string? NormalizeOriginalName(string name)
    {
        if (!PlainText.IsStorable(name))
        {
            return null;
        }

        var lastSegment = name[(name.LastIndexOfAny(['/', '\\']) + 1)..];
        var printable = string.Concat(lastSegment.Where(character => !char.IsControl(character))).Trim();
        return printable.Length is > 0 and <= MaxOriginalNameLength && printable.Trim('.').Length > 0 ? printable : null;
    }
}
