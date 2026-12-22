using System.Text.RegularExpressions;
using PdfReviewWorkspace.Api.Infrastructure;

namespace PdfReviewWorkspace.Api.Auth;

/// <summary>What a new account's username, display name and password may look like.</summary>
public static partial class CredentialRules
{
    public const int MaxUsernameLength = 32;
    public const int MaxDisplayNameLength = 60;
    public const int MinPasswordLength = 10;

    /// <summary>Hashing cost grows with input length, so an upper bound keeps a sign-in request cheap.</summary>
    public const int MaxPasswordLength = 128;

    public static bool IsUsername(string text) => UsernamePattern().IsMatch(text);

    /// <summary>Returns the problems found, keyed by request field. Empty when everything is acceptable.</summary>
    public static Dictionary<string, string[]> Validate(string username, string displayName, string password)
    {
        var errors = new Dictionary<string, string[]>();
        if (!IsUsername(username))
        {
            errors["username"] = ["Use 3 to 32 letters, digits, dots, dashes or underscores."];
        }

        if (displayName.Trim().Length is 0 or > MaxDisplayNameLength || !PlainText.IsSingleLine(displayName))
        {
            errors["displayName"] = ["Use 1 to 60 characters on a single line."];
        }

        if (password.Length is < MinPasswordLength or > MaxPasswordLength)
        {
            errors["password"] = ["Use 10 to 128 characters."];
        }

        return errors;
    }

    [GeneratedRegex(@"\A[A-Za-z0-9._-]{3,32}\z", RegexOptions.CultureInvariant)]
    private static partial Regex UsernamePattern();
}
