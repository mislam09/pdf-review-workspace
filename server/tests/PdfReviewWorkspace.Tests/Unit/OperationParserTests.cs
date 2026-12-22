using System.Text.Json;
using PdfReviewWorkspace.Api.Documents.Inspection;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Review;

namespace PdfReviewWorkspace.Tests.Unit;

public sealed class OperationParserTests
{
    private const string NotePayload = """{"kind":"note","geometry":{"point":[1,2]},"pageIndex":0,"color":"pink","body":"b","quote":null}""";

    private static readonly IReadOnlyList<PageBox> Pages = [new PageBox(0, 0, 612, 792)];

    [Theory]
    [InlineData("annotation.create", 0, NotePayload)]
    [InlineData("annotation.create", 0, """{"kind":"area","geometry":{"quad":[10,20,20,20,20,10,10,10]},"pageIndex":0,"color":"blue","body":"","quote":null}""")]
    [InlineData("annotation.update", 3, """{"color":"orange","body":""}""")]
    [InlineData("annotation.setResolved", 1, """{"resolved":false}""")]
    [InlineData("annotation.delete", 1, "{}")]
    [InlineData("reply.create", 0, """{"annotationId":"0190c0de-0000-7000-8000-000000000021","body":"x"}""")]
    [InlineData("reply.update", 1, """{"body":"x"}""")]
    [InlineData("reply.delete", 1, "{}")]
    public void WellFormedOperationsAreAccepted(string type, int revision, string payload)
    {
        var (operation, problem) = Parse(type, revision, payload);

        Assert.Null(problem);
        Assert.Equal(revision, operation!.ExpectedRevision);
    }

    [Theory]
    [InlineData("annotation.explode", 1, "{}")]
    [InlineData("annotation.create", 1, NotePayload)]
    [InlineData("annotation.delete", -1, "{}")]
    [InlineData("annotation.delete", 1, "null")]
    [InlineData("annotation.delete", 1, "[]")]
    [InlineData("annotation.delete", 1, """{"force":true}""")]
    [InlineData("annotation.update", 1, """{"color":"orange"}""")]
    [InlineData("annotation.update", 1, """{"color":"orange","body":null}""")]
    [InlineData("annotation.update", 1, """{"color":"purple","body":""}""")]
    [InlineData("annotation.update", 1, """{"color":0,"body":""}""")]
    [InlineData("annotation.update", 1, """{"color":"green,blue","body":""}""")]
    [InlineData("annotation.update", 1, """{"color":"Green","body":""}""")]
    [InlineData("annotation.update", 1, """{"color":" green","body":""}""")]
    [InlineData("annotation.create", 0, """{"kind":"highlight,note","geometry":{"point":[1,2]},"pageIndex":0,"color":"pink","body":"b","quote":null}""")]
    [InlineData("annotation.update", 1, """{"color":"orange","body":"","authorId":"0190c0de-0000-7000-8000-000000000021"}""")]
    [InlineData("annotation.update", 1, """{"color":"orange","body":"broken \ud83d"}""")]
    [InlineData("annotation.update", 1, """{"color":"orange","body":"nul \u0000"}""")]
    [InlineData("annotation.setResolved", 1, """{"resolved":"yes"}""")]
    [InlineData("reply.create", 0, """{"annotationId":"nope","body":"x"}""")]
    [InlineData("reply.create", 0, """{"annotationId":"0190c0de-0000-7000-8000-000000000021","body":" \n\t "}""")]
    [InlineData("reply.update", 1, """{"body":""}""")]
    public void MalformedOperationsAreRefused(string type, int revision, string payload)
    {
        var (operation, problem) = Parse(type, revision, payload);

        Assert.Null(operation);
        Assert.NotNull(problem);
    }

    [Theory]
    [InlineData("""{"point":[1]}""")]
    [InlineData("""{"point":[1,2,3]}""")]
    [InlineData("""{"point":["1","2"]}""")]
    [InlineData("""{"point":[1e999,2]}""")]
    [InlineData("""{"point":[1,2],"quad":[10,20,20,20,20,10,10,10]}""")]
    [InlineData("""{"quad":[10,20,20,20,20,10,10,10]}""")]
    [InlineData("""{"quads":[]}""")]
    [InlineData("""{}""")]
    [InlineData("null")]
    [InlineData("[1,2]")]
    [InlineData("""{"circle":[1,2]}""")]
    public void GeometryMustMatchTheKindExactly(string geometry) =>
        Assert.NotNull(Parse("annotation.create", 0, NotePayload.Replace("""{"point":[1,2]}""", geometry, StringComparison.Ordinal)).Problem);

    [Theory]
    [InlineData(0, true)]
    [InlineData(-1, false)]
    [InlineData(1, false)]
    public void PageHasToExist(int pageIndex, bool accepted) =>
        Assert.Equal(accepted, Parse("annotation.create", 0, NotePayload.Replace("\"pageIndex\":0", $"\"pageIndex\":{pageIndex}", StringComparison.Ordinal)).Problem is null);

    [Theory]
    [InlineData(10_000, 2_000, true)]
    [InlineData(10_001, 2_000, false)]
    [InlineData(10_000, 2_001, false)]
    public void TextLengthIsLimited(int bodyLength, int quoteLength, bool accepted)
    {
        var payload = JsonSerializer.Serialize(new
        {
            kind = "note",
            geometry = new { point = new[] { 1, 2 } },
            pageIndex = 0,
            color = "pink",
            body = new string('ж', bodyLength),
            quote = new string('语', quoteLength),
        });

        Assert.Equal(accepted, Parse("annotation.create", 0, payload).Problem is null);
    }

    private static (ReviewOperation? Operation, string? Problem) Parse(string type, int revision, string payload)
    {
        var request = new OperationRequest(Guid.NewGuid(), Guid.NewGuid(), revision, type, JsonSerializer.Deserialize<JsonElement>(payload, ApiJson.Options));
        return OperationParser.Parse(request, Pages);
    }
}
