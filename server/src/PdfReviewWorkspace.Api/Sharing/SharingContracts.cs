using PdfReviewWorkspace.Api.Documents;

namespace PdfReviewWorkspace.Api.Sharing;

public sealed record MemberDto(Guid UserId, string Username, string DisplayName, DocumentRole Role, DateTimeOffset JoinedAt);

public sealed record MembersResponse(IReadOnlyList<MemberDto> Members);

public sealed record CreateInvitationRequest(DocumentRole Role);

public sealed record InvitationTokenRequest(string Token);

public sealed record InvitationDto(
    Guid Id,
    DocumentRole Role,
    InvitationStatus Status,
    DateTimeOffset CreatedAt,
    DateTimeOffset ExpiresAt,
    string? AcceptedByName);

public sealed record InvitationsResponse(IReadOnlyList<InvitationDto> Invitations);

/// <summary>The only response that ever contains the token.</summary>
public sealed record InvitationCreatedResponse(InvitationDto Invitation, string Token);

/// <param name="DocumentId">Only present for someone who is already a member.</param>
public sealed record InvitationPreviewResponse(
    Guid? DocumentId,
    string DocumentTitle,
    string OwnerName,
    DocumentRole Role,
    DateTimeOffset ExpiresAt,
    bool AlreadyMember);

public sealed record InvitationAcceptedResponse(DocumentDto Document, bool AlreadyMember);
