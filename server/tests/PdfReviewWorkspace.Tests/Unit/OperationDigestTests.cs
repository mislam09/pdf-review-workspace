using System.Text.Json;
using PdfReviewWorkspace.Api.Review;

namespace PdfReviewWorkspace.Tests.Unit;

public sealed class OperationDigestTests
{
    private static readonly Guid Entity = Guid.Parse("0190c0de-0000-7000-8000-000000000020");

    [Fact]
    public void PropertyOrderAndWhitespaceDoNotMatter() => Assert.Equal(
        Digest("""{"color":"blue","body":"a","geometry":{"x":1,"y":[1,2]}}"""),
        Digest("""{ "geometry": { "y": [ 1, 2 ], "x": 1 }, "body": "a", "color": "blue" }"""));

    [Theory]
    [InlineData("""{"color":"blue","body":"b"}""")]
    [InlineData("""{"color":"blue","body":"a "}""")]
    [InlineData("""{"color":"blue","body":"a","extra":null}""")]
    [InlineData("""{"color":"blue"}""")]
    public void DifferentContentGivesADifferentDigest(string payload) =>
        Assert.NotEqual(Digest("""{"color":"blue","body":"a"}"""), Digest(payload));

    [Fact]
    public void ArrayOrderMatters() => Assert.NotEqual(Digest("""{"a":[1,2]}"""), Digest("""{"a":[2,1]}"""));

    [Fact]
    public void EveryPartOfTheOperationCounts()
    {
        var original = Digest("{}");

        Assert.NotEqual(original, Digest("{}", type: "reply.delete"));
        Assert.NotEqual(original, Digest("{}", revision: 2));
        Assert.NotEqual(original, Digest("{}", entity: Guid.NewGuid()));
    }

    [Fact]
    public void DigestDoesNotDependOnTheOperationId() => Assert.Equal(Digest("{}"), Digest("{}"));

    [Fact]
    public void TextThatIsNotValidUnicodeStillHasADigest() => Assert.NotEmpty(Digest("""{"body":"\ud83d","\ud83d":1}"""));

    private static byte[] Digest(string payload, string type = "annotation.delete", int revision = 1, Guid? entity = null) =>
        OperationDigest.Compute(new OperationRequest(Guid.NewGuid(), entity ?? Entity, revision, type, JsonDocument.Parse(payload).RootElement));
}
