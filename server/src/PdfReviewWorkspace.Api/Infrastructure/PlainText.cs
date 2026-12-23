namespace PdfReviewWorkspace.Api.Infrastructure;

/// <summary>Checks on user-supplied text. Text is never treated as HTML, and comments are stored exactly as sent.</summary>
public static class PlainText
{
    /// <summary>
    /// False for text PostgreSQL cannot store: it has no representation for NUL, and half of a
    /// surrogate pair has no UTF-8 encoding.
    /// </summary>
    public static bool IsStorable(string text)
    {
        for (var i = 0; i < text.Length; i++)
        {
            if (text[i] == '\0')
            {
                return false;
            }

            if (char.IsSurrogate(text[i]))
            {
                if (i + 1 == text.Length || !char.IsSurrogatePair(text[i], text[i + 1]))
                {
                    return false;
                }

                i++;
            }
        }

        return true;
    }

    /// <summary>True for storable text without control characters such as line breaks.</summary>
    public static bool IsSingleLine(string text) => IsStorable(text) && !text.Any(char.IsControl);

    /// <summary>
    /// Removes the invisible characters that force a writing direction. Titles and names appear in the
    /// middle of the interface's own sentences, and one that is left open would reverse the words after
    /// it. Right-to-left text does not depend on them, and the marks it does use (such as U+200F) stay.
    /// </summary>
    public static string WithoutDirectionControls(string text) =>
        string.Concat(text.Where(character => character is not ((>= '\u202a' and <= '\u202e') or (>= '\u2066' and <= '\u2069'))));
}
