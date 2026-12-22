using System.Text.Json;
using System.Text.Json.Serialization;
using PdfReviewWorkspace.Api.Documents.Inspection;
using PdfReviewWorkspace.Api.Infrastructure;

namespace PdfReviewWorkspace.Api.Review;

/// <summary>Turns raw operations into typed ones, or explains why that is not possible.</summary>
public static class OperationParser
{
    public const int MaxBodyLength = 10_000;
    public const int MaxQuoteLength = 2_000;

    /// <summary>Like the rest of the API, but unknown properties are errors: a payload claiming an author or a time is refused, not ignored.</summary>
    private static readonly JsonSerializerOptions PayloadOptions = new(ApiJson.Options)
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
    };

    /// <summary>Returns either the operation or a message for the person who made the change.</summary>
    public static (ReviewOperation? Operation, string? Problem) Parse(OperationRequest request, IReadOnlyList<PageBox> pages)
    {
        ReviewOperation? operation;
        try
        {
            operation = ReadPayload(request);
        }
        catch (JsonException)
        {
            return (null, "The content of this change does not have the expected form.");
        }

        if (operation is null)
        {
            return (null, "This server does not know this kind of change.");
        }

        var isCreate = operation is CreateAnnotation or CreateReply;
        if (request.ExpectedRevision < 0 || (isCreate && request.ExpectedRevision != 0))
        {
            return (null, "The expected revision does not fit this kind of change.");
        }

        var problem = FindProblem(operation, pages);
        return problem is null ? (operation, null) : (null, problem);
    }

    private static ReviewOperation? ReadPayload(OperationRequest request)
    {
        var (id, revision) = (request.EntityId, request.ExpectedRevision);
        switch (request.Type)
        {
            case "annotation.create":
                var mark = Read<CreateAnnotationPayload>(request);
                return mark.Geometry.Kind == mark.Kind
                    ? new CreateAnnotation(id, mark.Geometry, mark.PageIndex, mark.Color, mark.Body, mark.Quote)
                    : throw new JsonException("The geometry belongs to another kind of mark.");
            case "annotation.update":
                var edit = Read<UpdateAnnotationPayload>(request);
                return new UpdateAnnotation(id, revision, edit.Color, edit.Body);
            case "annotation.setResolved":
                return new SetAnnotationResolved(id, revision, Read<SetResolvedPayload>(request).Resolved);
            case "annotation.delete":
                Read<EmptyPayload>(request);
                return new DeleteAnnotation(id, revision);
            case "reply.create":
                var reply = Read<CreateReplyPayload>(request);
                return new CreateReply(id, reply.AnnotationId, reply.Body);
            case "reply.update":
                return new UpdateReply(id, revision, Read<UpdateReplyPayload>(request).Body);
            case "reply.delete":
                Read<EmptyPayload>(request);
                return new DeleteReply(id, revision);
            default:
                return null;
        }
    }

    private static T Read<T>(OperationRequest request) =>
        request.Payload.Deserialize<T>(PayloadOptions) ?? throw new JsonException("The payload is null.");

    private static string? FindProblem(ReviewOperation operation, IReadOnlyList<PageBox> pages) => operation switch
    {
        CreateAnnotation create => FindBodyProblem(create.Body) ?? FindQuoteProblem(create.Quote) ?? FindPlacementProblem(create, pages),
        UpdateAnnotation update => FindBodyProblem(update.Body),
        CreateReply create => FindReplyProblem(create.Body),
        UpdateReply update => FindReplyProblem(update.Body),
        _ => null,
    };

    private static string? FindPlacementProblem(CreateAnnotation create, IReadOnlyList<PageBox> pages) =>
        create.PageIndex >= 0 && create.PageIndex < pages.Count
            ? GeometryRules.FindProblem(create.Geometry, pages[create.PageIndex])
            : "This document has no such page.";

    private static string? FindReplyProblem(string body) =>
        string.IsNullOrWhiteSpace(body) ? "A reply cannot be empty." : FindBodyProblem(body);

    private static string? FindBodyProblem(string body) =>
        body.Length > MaxBodyLength ? $"A comment can have at most {MaxBodyLength} characters."
        : PlainText.IsStorable(body) ? null
        : UnstorableText;

    private static string? FindQuoteProblem(string? quote) =>
        quote is null ? null
        : quote.Length > MaxQuoteLength ? $"The quoted text can have at most {MaxQuoteLength} characters."
        : PlainText.IsStorable(quote) ? null
        : UnstorableText;

    private const string UnstorableText = "The text contains a character that cannot be stored.";

    private sealed record CreateAnnotationPayload(
        AnnotationKind Kind, AnnotationGeometry Geometry, int PageIndex, AnnotationColor Color, string Body, string? Quote);

    private sealed record UpdateAnnotationPayload(AnnotationColor Color, string Body);

    private sealed record SetResolvedPayload(bool Resolved);

    private sealed record CreateReplyPayload(Guid AnnotationId, string Body);

    private sealed record UpdateReplyPayload(string Body);

    private sealed record EmptyPayload;
}
