using PdfReviewWorkspace.Api.Review;

namespace PdfReviewWorkspace.Tests.Support;

/// <summary>An operation as a client would send it. The payload is any object that serializes to the wanted JSON.</summary>
public sealed record TestOperation(Guid OpId, Guid EntityId, int ExpectedRevision, string Type, object Payload)
{
    public static TestOperation Note(Guid? id = null, string body = "A note", double x = 100, double y = 100, int pageIndex = 0) =>
        CreateMark(new { kind = "note", geometry = new { point = new[] { x, y } }, pageIndex, color = "yellow", body, quote = (string?)null }, id);

    public static TestOperation Highlight(Guid? id = null, string body = "", string? quote = "quoted text") =>
        CreateMark(new { kind = "highlight", geometry = new { quads = new[] { Rectangle(60, 660, 300, 680) } }, pageIndex = 0, color = "green", body, quote }, id);

    public static TestOperation CreateMark(object payload, Guid? id = null) =>
        new(Guid.NewGuid(), id ?? Guid.NewGuid(), 0, "annotation.create", payload);

    public static TestOperation Edit(Guid id, int revision, string body = "Edited", string color = "blue") =>
        new(Guid.NewGuid(), id, revision, "annotation.update", new { color, body });

    public static TestOperation Resolve(Guid id, int revision, bool resolved = true) =>
        new(Guid.NewGuid(), id, revision, "annotation.setResolved", new { resolved });

    public static TestOperation Delete(Guid id, int revision) => new(Guid.NewGuid(), id, revision, "annotation.delete", new { });

    public static TestOperation Reply(Guid markId, Guid? id = null, string body = "A reply") =>
        new(Guid.NewGuid(), id ?? Guid.NewGuid(), 0, "reply.create", new { annotationId = markId, body });

    public static TestOperation EditReply(Guid id, int revision, string body = "Edited reply") =>
        new(Guid.NewGuid(), id, revision, "reply.update", new { body });

    public static TestOperation DeleteReply(Guid id, int revision) => new(Guid.NewGuid(), id, revision, "reply.delete", new { });

    /// <summary>Corners in reader order for an unrotated page.</summary>
    public static double[] Rectangle(double left, double bottom, double right, double top) =>
        [left, top, right, top, right, bottom, left, bottom];
}

public static class ResultAssertions
{
    public static OperationResultDto OnlyResult(this OperationsResponse response) => Assert.Single(response.Results);

    public static void IsAccepted(this OperationResultDto result, int revision)
    {
        Assert.Equal((OperationStatus.Accepted, null, (string?)null), (result.Status, result.Code, result.Message));
        Assert.Equal(revision, result.Revision);
        Assert.NotNull(result.Sequence);
        Assert.Null(result.Current);
    }

    public static void IsRejected(this OperationResultDto result, ResultCode code) => HasNoEffect(result, OperationStatus.Rejected, code);

    public static CurrentEntityDto IsConflict(this OperationResultDto result, ResultCode code)
    {
        HasNoEffect(result, OperationStatus.Conflict, code);
        return Assert.IsType<CurrentEntityDto>(result.Current);
    }

    private static void HasNoEffect(OperationResultDto result, OperationStatus status, ResultCode code)
    {
        Assert.Equal((status, code), (result.Status, result.Code));
        Assert.Null(result.Sequence);
        Assert.Null(result.Revision);
        Assert.False(string.IsNullOrWhiteSpace(result.Message));
    }
}
