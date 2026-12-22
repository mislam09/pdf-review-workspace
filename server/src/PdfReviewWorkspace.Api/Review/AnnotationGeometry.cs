using System.Text.Json;
using System.Text.Json.Serialization;

namespace PdfReviewWorkspace.Api.Review;

/// <summary>A position in PDF user space.</summary>
public readonly record struct PdfPoint(double X, double Y);

/// <summary>Four corners in the order the reader sees them on the displayed page: top left, top right, bottom right, bottom left.</summary>
public readonly record struct Quad(PdfPoint TopLeft, PdfPoint TopRight, PdfPoint BottomRight, PdfPoint BottomLeft)
{
    public PdfPoint[] Corners => [TopLeft, TopRight, BottomRight, BottomLeft];
}

/// <summary>Where a mark is on its page. In JSON the property name tells which of the three shapes it is.</summary>
[JsonConverter(typeof(AnnotationGeometryConverter))]
public abstract record AnnotationGeometry
{
    public abstract AnnotationKind Kind { get; }
}

public sealed record HighlightGeometry(IReadOnlyList<Quad> Quads) : AnnotationGeometry
{
    public override AnnotationKind Kind => AnnotationKind.Highlight;
}

public sealed record AreaGeometry(Quad Quad) : AnnotationGeometry
{
    public override AnnotationKind Kind => AnnotationKind.Area;
}

public sealed record NoteGeometry(PdfPoint Point) : AnnotationGeometry
{
    public override AnnotationKind Kind => AnnotationKind.Note;
}

/// <summary>
/// Reads and writes <c>{"quads": [[8 numbers], …]}</c>, <c>{"quad": [8 numbers]}</c> and
/// <c>{"point": [x, y]}</c>. Anything else is a format error, so no free-form JSON reaches the database.
/// </summary>
public sealed class AnnotationGeometryConverter : JsonConverter<AnnotationGeometry>
{
    private const int NumbersPerQuad = 8;
    private const int NumbersPerPoint = 2;

    public override AnnotationGeometry Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        Expect(reader.TokenType == JsonTokenType.StartObject);
        ReadNext(ref reader, JsonTokenType.PropertyName);
        var shape = reader.GetString();
        ReadNext(ref reader, JsonTokenType.StartArray);
        AnnotationGeometry geometry = shape switch
        {
            "quads" => new HighlightGeometry(ReadQuads(ref reader)),
            "quad" => new AreaGeometry(ReadQuad(ref reader)),
            "point" => new NoteGeometry(ReadPoint(ref reader)),
            _ => throw new JsonException("Unknown geometry."),
        };
        ReadNext(ref reader, JsonTokenType.EndObject);
        return geometry;
    }

    public override void Write(Utf8JsonWriter writer, AnnotationGeometry value, JsonSerializerOptions options)
    {
        writer.WriteStartObject();
        switch (value)
        {
            case HighlightGeometry highlight:
                writer.WriteStartArray("quads");
                foreach (var quad in highlight.Quads)
                {
                    writer.WriteStartArray();
                    WriteCorners(writer, quad);
                }

                writer.WriteEndArray();
                break;
            case AreaGeometry area:
                writer.WriteStartArray("quad");
                WriteCorners(writer, area.Quad);
                break;
            case NoteGeometry note:
                writer.WriteStartArray("point");
                writer.WriteNumberValue(note.Point.X);
                writer.WriteNumberValue(note.Point.Y);
                writer.WriteEndArray();
                break;
            default:
                throw new NotSupportedException($"No JSON form is defined for {value.GetType().Name}.");
        }

        writer.WriteEndObject();
    }

    private static void WriteCorners(Utf8JsonWriter writer, Quad quad)
    {
        foreach (var corner in quad.Corners)
        {
            writer.WriteNumberValue(corner.X);
            writer.WriteNumberValue(corner.Y);
        }

        writer.WriteEndArray();
    }

    private static List<Quad> ReadQuads(ref Utf8JsonReader reader)
    {
        var quads = new List<Quad>();
        while (reader.Read() && reader.TokenType == JsonTokenType.StartArray)
        {
            quads.Add(ReadQuad(ref reader));
        }

        Expect(reader.TokenType == JsonTokenType.EndArray);
        return quads;
    }

    private static Quad ReadQuad(ref Utf8JsonReader reader)
    {
        Span<double> n = stackalloc double[NumbersPerQuad];
        ReadNumbers(ref reader, n);
        return new Quad(new PdfPoint(n[0], n[1]), new PdfPoint(n[2], n[3]), new PdfPoint(n[4], n[5]), new PdfPoint(n[6], n[7]));
    }

    private static PdfPoint ReadPoint(ref Utf8JsonReader reader)
    {
        Span<double> n = stackalloc double[NumbersPerPoint];
        ReadNumbers(ref reader, n);
        return new PdfPoint(n[0], n[1]);
    }

    /// <summary>Fills <paramref name="target"/> from an array that must have exactly as many numbers.</summary>
    private static void ReadNumbers(ref Utf8JsonReader reader, scoped Span<double> target)
    {
        for (var i = 0; i < target.Length; i++)
        {
            ReadNext(ref reader, JsonTokenType.Number);
            target[i] = reader.GetDouble();
        }

        ReadNext(ref reader, JsonTokenType.EndArray);
    }

    private static void ReadNext(ref Utf8JsonReader reader, JsonTokenType expected) =>
        Expect(reader.Read() && reader.TokenType == expected);

    private static void Expect(bool condition)
    {
        if (!condition)
        {
            throw new JsonException("The geometry does not have the expected form.");
        }
    }
}
