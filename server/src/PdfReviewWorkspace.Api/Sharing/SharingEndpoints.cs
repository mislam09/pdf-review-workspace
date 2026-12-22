using System.Security.Claims;
using PdfReviewWorkspace.Api.Auth;
using PdfReviewWorkspace.Api.Infrastructure;

namespace PdfReviewWorkspace.Api.Sharing;

public static class SharingEndpoints
{
    public static void MapSharing(this IEndpointRouteBuilder api)
    {
        var document = api.MapGroup("/documents/{documentId:guid}");
        document.MapGet("/members", async (Guid documentId, ClaimsPrincipal user, MemberService members, CancellationToken cancellationToken) =>
            new MembersResponse(await members.ListAsync(documentId, user.GetUserId(), cancellationToken)));
        document.MapDelete("/members/{memberId:guid}", async (Guid documentId, Guid memberId, ClaimsPrincipal user, MemberService members, CancellationToken cancellationToken) =>
        {
            await members.RemoveAsync(documentId, memberId, user.GetUserId(), cancellationToken);
            return Results.NoContent();
        });

        document.MapGet("/invitations", async (Guid documentId, ClaimsPrincipal user, InvitationService invitations, CancellationToken cancellationToken) =>
            new InvitationsResponse(await invitations.ListAsync(documentId, user.GetUserId(), cancellationToken)));
        document.MapPost("/invitations", async (Guid documentId, CreateInvitationRequest request, ClaimsPrincipal user, InvitationService invitations, CancellationToken cancellationToken) =>
        {
            var created = await invitations.CreateAsync(documentId, user.GetUserId(), request.Role, cancellationToken);
            return Results.Created((string?)null, created);
        }).RequireRateLimiting(RateLimits.Invitations);
        document.MapDelete("/invitations/{invitationId:guid}", async (Guid documentId, Guid invitationId, ClaimsPrincipal user, InvitationService invitations, CancellationToken cancellationToken) =>
        {
            await invitations.RevokeAsync(documentId, invitationId, user.GetUserId(), cancellationToken);
            return Results.NoContent();
        });

        // The token travels in the body. In a path or query string it would end up in access logs.
        var redeem = api.MapGroup("/invitations").RequireRateLimiting(RateLimits.Invitations);
        redeem.MapPost("/preview", (InvitationTokenRequest request, ClaimsPrincipal user, InvitationService invitations, CancellationToken cancellationToken) =>
            invitations.PreviewAsync(request.Token, user.GetUserId(), cancellationToken));
        redeem.MapPost("/accept", (InvitationTokenRequest request, ClaimsPrincipal user, InvitationService invitations, CancellationToken cancellationToken) =>
            invitations.AcceptAsync(request.Token, user.GetUserId(), cancellationToken));
    }
}
