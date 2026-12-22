using System.Text;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Net.Http.Headers;
using PdfReviewWorkspace.Api.Infrastructure;

namespace PdfReviewWorkspace.Api.Documents.Publishing;

/// <summary>
/// The multipart upload, read as a stream. The text fields come first, which lets the server refuse
/// a request before the file has been transferred. <paramref name="File"/> reads straight from the
/// request, so the PDF is never held in memory.
/// </summary>
public sealed record PublishForm(PublishMetadata Metadata, Stream File)
{
    private const int MaxFieldBytes = 4096;

    private static readonly UTF8Encoding StrictUtf8 = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);

    public static async Task<PublishForm> ReadAsync(HttpRequest request, CancellationToken cancellationToken)
    {
        var reader = new MultipartReader(FindBoundary(request), request.Body);
        var fields = new Dictionary<string, string>();
        try
        {
            while (await reader.ReadNextSectionAsync(cancellationToken) is { } section)
            {
                var disposition = section.GetContentDispositionHeader();
                var name = disposition is null ? "" : HeaderUtilities.RemoveQuotes(disposition.Name).ToString();
                if (name == "file" && disposition!.IsFileDisposition())
                {
                    return new PublishForm(PublishMetadata.Parse(fields), section.Body);
                }

                if (!PublishMetadata.FieldNames.Contains(name) || !fields.TryAdd(name, await ReadFieldAsync(section, cancellationToken)))
                {
                    throw Malformed("The upload has an unknown or repeated field.");
                }
            }
        }
        catch (Exception exception) when (exception is InvalidDataException or DecoderFallbackException or (IOException and not BadHttpRequestException))
        {
            throw Malformed("The upload is not a complete multipart form.");
        }

        throw new ApiException(ApiProblem.Validation("file", "Send the PDF as the last field, named \"file\"."));
    }

    private static string FindBoundary(HttpRequest request)
    {
        if (MediaTypeHeaderValue.TryParse(request.ContentType, out var type)
            && type.MediaType.Equals("multipart/form-data", StringComparison.OrdinalIgnoreCase)
            && HeaderUtilities.RemoveQuotes(type.Boundary) is { Length: > 0 and <= 200 } boundary)
        {
            return boundary.ToString();
        }

        throw Malformed("Send the upload as multipart/form-data.");
    }

    private static async Task<string> ReadFieldAsync(MultipartSection section, CancellationToken cancellationToken)
    {
        var buffer = new byte[MaxFieldBytes + 1];
        var length = await section.Body.ReadAtLeastAsync(buffer, buffer.Length, throwOnEndOfStream: false, cancellationToken);
        return length <= MaxFieldBytes
            ? StrictUtf8.GetString(buffer, 0, length)
            : throw Malformed("A text field of the upload is too long.");
    }

    private static ApiException Malformed(string detail) => new(ApiProblem.BadRequest("validation_failed", detail));
}
