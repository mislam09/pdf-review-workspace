using System.Text.Json;
using System.Text.Json.Nodes;
using PdfReviewWorkspace.Api.Auth;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Review;
using PdfReviewWorkspace.Api.Sharing;
using PdfReviewWorkspace.Tests.Support;

namespace PdfReviewWorkspace.Tests.Unit;

/// <summary>
/// The JSON samples in /contracts/v1 are the agreement with the client. Reading one into the
/// server's type and writing it back must not lose, rename or reformat anything.
/// </summary>
public sealed class ContractTests
{
    private static readonly Dictionary<string, Type> Samples = new()
    {
        ["changes.json"] = typeof(ChangesResponse),
        ["document.json"] = typeof(DocumentDto),
        ["documents.json"] = typeof(DocumentListResponse),
        ["invitation-accepted.json"] = typeof(InvitationAcceptedResponse),
        ["invitation-created.json"] = typeof(InvitationCreatedResponse),
        ["invitation-preview.json"] = typeof(InvitationPreviewResponse),
        ["invitations.json"] = typeof(InvitationsResponse),
        ["members.json"] = typeof(MembersResponse),
        ["operations-request.json"] = typeof(OperationsRequest),
        ["operations-response.json"] = typeof(OperationsResponse),
        ["problem-validation.json"] = typeof(ApiProblem),
        ["problem.json"] = typeof(ApiProblem),
        ["session-anonymous.json"] = typeof(SessionResponse),
        ["session-signed-in.json"] = typeof(SessionResponse),
        ["snapshot.json"] = typeof(SnapshotResponse),
    };

    public static TheoryData<string> SampleNames => [.. Samples.Keys];

    [Fact]
    public void EverySampleIsTested() =>
        Assert.Equal(Samples.Keys.Order(), Directory.GetFiles(RepositoryFiles.ContractSamples).Select(path => Path.GetFileName(path)).Order());

    [Theory]
    [MemberData(nameof(SampleNames))]
    public void SampleSurvivesARoundTrip(string name)
    {
        var json = File.ReadAllText(Path.Combine(RepositoryFiles.ContractSamples, name));
        var strict = new JsonSerializerOptions(ApiJson.Options) { UnmappedMemberHandling = System.Text.Json.Serialization.JsonUnmappedMemberHandling.Disallow };

        var value = JsonSerializer.Deserialize(json, Samples[name], strict);
        var written = JsonSerializer.Serialize(value, Samples[name], strict);

        Assert.True(JsonNode.DeepEquals(JsonNode.Parse(json), JsonNode.Parse(written)), $"Written back as: {written}");
    }

    [Fact]
    public void EveryOperationInTheSampleIsUnderstood()
    {
        var json = File.ReadAllText(Path.Combine(RepositoryFiles.ContractSamples, "operations-request.json"));
        var batch = JsonSerializer.Deserialize<OperationsRequest>(json, ApiJson.Options)!;
        var pages = Enumerable.Repeat(new Api.Documents.Inspection.PageBox(0, 0, 612, 792), 5).ToList();

        Assert.All(batch.Operations, operation => Assert.Null(OperationParser.Parse(operation, pages).Problem));
        Assert.Equal(7, batch.Operations.Select(operation => operation.Type).Distinct().Count());
    }
}
