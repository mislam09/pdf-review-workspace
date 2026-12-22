using System.Text.RegularExpressions;
using PdfReviewWorkspace.Api.Infrastructure;

namespace PdfReviewWorkspace.Api.Documents.Publishing;

/// <summary>The fields a client sends ahead of the file.</summary>
public sealed partial record PublishMetadata(Guid PublishKey, string Title, string OriginalName, string Sha256)
{
    public static IReadOnlyList<string> FieldNames { get; } = ["publishKey", "title", "originalName", "sha256"];

    /// <summary>Checks all fields at once so that the client learns about every problem in one round trip.</summary>
    public static PublishMetadata Parse(IReadOnlyDictionary<string, string> fields)
    {
        var errors = new Dictionary<string, string[]>();
        if (!Guid.TryParseExact(fields.GetValueOrDefault("publishKey"), "D", out var publishKey))
        {
            errors["publishKey"] = ["Send the local document ID as a UUID."];
        }

        var title = DocumentNames.NormalizeTitle(fields.GetValueOrDefault("title", ""));
        if (title is null)
        {
            errors["title"] = [DocumentNames.TitleRule];
        }

        var originalName = DocumentNames.NormalizeOriginalName(fields.GetValueOrDefault("originalName", ""));
        if (originalName is null)
        {
            errors["originalName"] = [$"Send a file name of 1 to {DocumentNames.MaxOriginalNameLength} characters."];
        }

        var sha256 = fields.GetValueOrDefault("sha256", "");
        if (!Sha256Pattern().IsMatch(sha256))
        {
            errors["sha256"] = ["Send the SHA-256 of the file as 64 lowercase hexadecimal digits."];
        }

        return errors.Count == 0
            ? new PublishMetadata(publishKey, title!, originalName!, sha256)
            : throw new ApiException(ApiProblem.Validation(errors));
    }

    [GeneratedRegex(@"\A[0-9a-f]{64}\z", RegexOptions.CultureInvariant)]
    private static partial Regex Sha256Pattern();
}
