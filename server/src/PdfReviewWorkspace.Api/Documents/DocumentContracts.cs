namespace PdfReviewWorkspace.Api.Documents;

public sealed record DocumentDto(
    Guid Id,
    string Title,
    string OriginalName,
    string Sha256,
    long SizeBytes,
    int PageCount,
    Guid OwnerId,
    string OwnerName,
    DocumentRole Role,
    DateTimeOffset CreatedAt,
    DateTimeOffset ModifiedAt,
    DateTimeOffset? PublishedAt,
    Guid? PublishKey,
    long LatestSequence,
    int OpenThreads,
    int ResolvedThreads);

public sealed record DocumentListResponse(IReadOnlyList<DocumentDto> Documents);

public sealed record RenameRequest(string Title);
