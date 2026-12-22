using System.Buffers;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace PdfReviewWorkspace.Api.Review;

/// <summary>
/// Fingerprint of an operation's content, used to notice when an operation ID is reused for
/// something else. It covers the type, entity, expected revision and payload as JSON with sorted
/// property names and no whitespace. Strings and numbers are taken exactly as the client wrote them,
/// which a retry repeats byte for byte.
/// </summary>
public static class OperationDigest
{
    public static byte[] Compute(OperationRequest operation)
    {
        var canonical = new ArrayBufferWriter<byte>();
        using (var writer = new Utf8JsonWriter(canonical))
        {
            writer.WriteStartObject();
            writer.WriteString("entityId", operation.EntityId);
            writer.WriteNumber("expectedRevision", operation.ExpectedRevision);
            writer.WritePropertyName("payload");
            WriteCanonical(writer, operation.Payload);
            writer.WriteString("type", operation.Type);
            writer.WriteEndObject();
        }

        return SHA256.HashData(canonical.WrittenSpan);
    }

    private static void WriteCanonical(Utf8JsonWriter writer, JsonElement element)
    {
        switch (element.ValueKind)
        {
            case JsonValueKind.Object:
                writer.WriteStartObject();
                foreach (var (name, value) in element.EnumerateObject()
                    .Select(property => (Name: RawName(property), property.Value))
                    .OrderBy(property => property.Name, StringComparer.Ordinal))
                {
                    writer.WritePropertyName(name);
                    WriteCanonical(writer, value);
                }

                writer.WriteEndObject();
                break;
            case JsonValueKind.Array:
                writer.WriteStartArray();
                foreach (var item in element.EnumerateArray())
                {
                    WriteCanonical(writer, item);
                }

                writer.WriteEndArray();
                break;
            default:
                writer.WriteRawValue(JsonMarshal.GetRawUtf8Value(element), skipInputValidation: true);
                break;
        }
    }

    /// <summary>JsonProperty.Name would throw on an escape sequence that is not valid Unicode.</summary>
    private static string RawName(JsonProperty property) => Encoding.UTF8.GetString(JsonMarshal.GetRawUtf8PropertyName(property));
}
