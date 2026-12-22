using System.Buffers.Text;
using System.Security.Cryptography;

namespace PdfReviewWorkspace.Api.Sharing;

/// <summary>
/// The secret in an invitation link. The database only holds its hash, so someone who can read the
/// database cannot use pending invitations. A fast hash is enough because the token is random and
/// far too long to guess, unlike a password.
/// </summary>
public static class InvitationToken
{
    private const int RandomBytes = 32;

    public static string Create() => Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(RandomBytes));

    /// <summary>Returns the stored form of a token, or null when the text cannot be a token at all.</summary>
    public static byte[]? TryHash(string token) =>
        Base64Url.IsValid(token, out var length) && length == RandomBytes
            ? SHA256.HashData(Base64Url.DecodeFromChars(token))
            : null;
}
