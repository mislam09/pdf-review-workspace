namespace PdfReviewWorkspace.Api.Infrastructure;

/// <summary>Checks on user-supplied text. Text is stored exactly as sent and is never treated as HTML.</summary>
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
}
