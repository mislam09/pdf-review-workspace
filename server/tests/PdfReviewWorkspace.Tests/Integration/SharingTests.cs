using System.Net;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Sharing;
using PdfReviewWorkspace.Tests.Support;

namespace PdfReviewWorkspace.Tests.Integration;

public sealed class SharingTests(PostgresServer postgres, TestApp app) : IClassFixture<TestApp>
{
    [Fact]
    public async Task InvitationGivesAccessWithItsRole()
    {
        using var owner = await app.CreateClient().RegisterAsync("Ana");
        using var guest = await app.CreateClient().RegisterAsync("Ben");
        var document = await owner.PublishAsync();
        var created = await owner.PostAsync<InvitationCreatedResponse>($"/api/documents/{document.Id}/invitations", new { role = "reviewer" });
        Assert.Equal((DocumentRole.Reviewer, InvitationStatus.Pending, null), (created.Invitation.Role, created.Invitation.Status, created.Invitation.AcceptedByName));
        Assert.Equal(TimeSpan.FromDays(7), created.Invitation.ExpiresAt - created.Invitation.CreatedAt);

        var preview = await PreviewAsync(guest, created.Token);
        // The preview does not give away the document's ID before the invitation is accepted.
        Assert.Equal(new InvitationPreviewResponse(null, document.Title, "Ana", DocumentRole.Reviewer, created.Invitation.ExpiresAt, AlreadyMember: false), preview);
        await guest.GetAsync($"/api/documents/{document.Id}").ShouldBeProblemAsync(404, "document_unavailable");

        var accepted = await ApiClient.ReadAsync<InvitationAcceptedResponse>(await guest.AcceptAsync(created.Token));

        Assert.False(accepted.AlreadyMember);
        Assert.Equal((document.Id, DocumentRole.Reviewer, "Ana"), (accepted.Document.Id, accepted.Document.Role, accepted.Document.OwnerName));
        // The key links the owner's local copy to the document and is nobody else's business.
        Assert.Null(accepted.Document.PublishKey);
        (await guest.ApplyAsync(document.Id, TestOperation.Note())).OnlyResult().IsAccepted(1);
        var members = (await guest.GetAsync<MembersResponse>($"/api/documents/{document.Id}/members")).Members;
        Assert.Equal([("Ana", DocumentRole.Owner), ("Ben", DocumentRole.Reviewer)], members.Select(member => (member.DisplayName, member.Role)));
        var listed = Assert.Single(await ListInvitationsAsync(owner, document.Id));
        Assert.Equal((created.Invitation.Id, InvitationStatus.Accepted, "Ben"), (listed.Id, listed.Status, listed.AcceptedByName));
    }

    [Fact]
    public async Task OpeningAUsedLinkAgainWorksOnlyForThePersonWhoUsedIt()
    {
        using var owner = await app.CreateClient().RegisterAsync();
        using var guest = await app.CreateClient().RegisterAsync();
        using var stranger = await app.CreateClient().RegisterAsync();
        var document = await owner.PublishAsync();
        var token = await owner.InviteAsync(document.Id, DocumentRole.Viewer);
        await guest.AcceptAsync(token);

        Assert.True((await ApiClient.ReadAsync<InvitationAcceptedResponse>(await guest.AcceptAsync(token))).AlreadyMember);
        Assert.Equal((document.Id, true), ((await PreviewAsync(guest, token)).DocumentId!.Value, (await PreviewAsync(guest, token)).AlreadyMember));
        await stranger.AcceptAsync(token).ShouldBeProblemAsync(410, "invitation_used");
        await stranger.SendAsync(HttpMethod.Post, "/api/invitations/preview", new { token }).ShouldBeProblemAsync(410, "invitation_used");

        // Someone who was removed cannot walk back in through the old link.
        await RemoveAsync(owner, document.Id, guest);
        await guest.AcceptAsync(token).ShouldBeProblemAsync(410, "invitation_used");
        await SharedDocument.JoinAsync(owner, guest, document.Id, DocumentRole.Reviewer);
        Assert.Equal(DocumentRole.Reviewer, (await guest.GetAsync<DocumentDto>($"/api/documents/{document.Id}")).Role);
    }

    [Fact]
    public async Task MemberWhoOpensAnUnusedLinkDoesNotUseItUp()
    {
        var shared = await SharedDocument.CreateAsync(app);
        var token = await shared.Owner.InviteAsync(shared.Id, DocumentRole.Viewer);

        foreach (var member in new[] { shared.Owner, shared.Reviewer })
        {
            var accepted = await ApiClient.ReadAsync<InvitationAcceptedResponse>(await member.AcceptAsync(token));
            Assert.True(accepted.AlreadyMember);
        }

        Assert.Equal(DocumentRole.Reviewer, (await shared.Reviewer.GetAsync<DocumentDto>($"/api/documents/{shared.Id}")).Role);
        Assert.False((await ApiClient.ReadAsync<InvitationAcceptedResponse>(await shared.Outsider.AcceptAsync(token))).AlreadyMember);
    }

    [Fact]
    public async Task ParallelAcceptancesAdmitOnePerson()
    {
        using var owner = await app.CreateClient().RegisterAsync();
        var document = await owner.PublishAsync();
        var token = await owner.InviteAsync(document.Id, DocumentRole.Reviewer);
        var guests = await Task.WhenAll(Enumerable.Range(0, 6).Select(_ => app.CreateClient().RegisterAsync()));
        await Task.WhenAll(guests.Select(guest => guest.GetCsrfTokenAsync()));

        var responses = await Task.WhenAll(guests.Select(guest => Task.Run(() => guest.AcceptAsync(token))));

        Assert.Single(responses, response => response.StatusCode == HttpStatusCode.OK);
        foreach (var refused in responses.Where(response => response.StatusCode != HttpStatusCode.OK))
        {
            await refused.ShouldBeProblemAsync(410, "invitation_used");
        }

        Assert.Equal(2, (await owner.GetAsync<MembersResponse>($"/api/documents/{document.Id}/members")).Members.Count);
    }

    [Fact]
    public async Task DoubleClickOnALinkSucceedsTwice()
    {
        using var owner = await app.CreateClient().RegisterAsync();
        using var guest = await app.CreateClient().RegisterAsync();
        var document = await owner.PublishAsync();
        var token = await owner.InviteAsync(document.Id, DocumentRole.Reviewer);
        await guest.GetCsrfTokenAsync();

        var responses = await Task.WhenAll(Enumerable.Range(0, 5).Select(_ => Task.Run(() => guest.AcceptAsync(token))));

        var accepted = await Task.WhenAll(responses.Select(ApiClient.ReadAsync<InvitationAcceptedResponse>));
        Assert.Single(accepted, response => !response.AlreadyMember);
    }

    [Fact]
    public async Task InvitationExpiresAfterSevenDays()
    {
        await using var ownClock = await TestApp.StartAsync(postgres);
        using var owner = await ownClock.CreateClient().RegisterAsync();
        using var guest = await ownClock.CreateClient().RegisterAsync();
        var document = await owner.PublishAsync();
        var token = await owner.InviteAsync(document.Id, DocumentRole.Viewer);

        ownClock.Clock.Advance(TimeSpan.FromDays(7) - TimeSpan.FromMinutes(1));
        Assert.False((await PreviewAsync(guest, token)).AlreadyMember);
        ownClock.Clock.Advance(TimeSpan.FromMinutes(1));

        await guest.SendAsync(HttpMethod.Post, "/api/invitations/preview", new { token }).ShouldBeProblemAsync(410, "invitation_expired");
        await guest.AcceptAsync(token).ShouldBeProblemAsync(410, "invitation_expired");
        Assert.Equal(InvitationStatus.Expired, Assert.Single(await ListInvitationsAsync(owner, document.Id)).Status);
    }

    [Fact]
    public async Task RevokedInvitationStopsWorking()
    {
        var shared = await SharedDocument.CreateAsync(app);
        var created = await shared.Owner.PostAsync<InvitationCreatedResponse>($"/api/documents/{shared.Id}/invitations", new { role = "viewer" });
        var path = $"/api/documents/{shared.Id}/invitations/{created.Invitation.Id}";

        // Repeating it is harmless, for example after a lost response.
        Assert.Equal(HttpStatusCode.NoContent, (await shared.Owner.SendAsync(HttpMethod.Delete, path)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await shared.Owner.SendAsync(HttpMethod.Delete, path)).StatusCode);

        await shared.Outsider.AcceptAsync(created.Token).ShouldBeProblemAsync(410, "invitation_revoked");
        await shared.Outsider.SendAsync(HttpMethod.Post, "/api/invitations/preview", new { token = created.Token }).ShouldBeProblemAsync(410, "invitation_revoked");
        var invitations = await ListInvitationsAsync(shared.Owner, shared.Id);
        Assert.Equal(InvitationStatus.Revoked, invitations.Single(invitation => invitation.Id == created.Invitation.Id).Status);

        var accepted = invitations.First(invitation => invitation.Status == InvitationStatus.Accepted);
        await shared.Owner.SendAsync(HttpMethod.Delete, $"/api/documents/{shared.Id}/invitations/{accepted.Id}").ShouldBeProblemAsync(409, "invitation_not_pending");
        var other = await shared.Owner.PublishAsync();
        await shared.Owner.SendAsync(HttpMethod.Delete, $"/api/documents/{other.Id}/invitations/{accepted.Id}").ShouldBeProblemAsync(404, "invitation_invalid");
    }

    [Fact]
    public async Task OnlyFinishedPublicationsCanBeShared()
    {
        using var owner = await app.CreateClient().RegisterAsync();
        var document = await ApiClient.ReadAsync<DocumentDto>(await owner.UploadAsync(RepositoryFiles.ReadPdf("text-mixed-sizes.pdf")));
        var path = $"/api/documents/{document.Id}/invitations";

        await owner.SendAsync(HttpMethod.Post, path, new { role = "viewer" }).ShouldBeProblemAsync(409, "publication_incomplete");
        await owner.PostAsync<DocumentDto>($"/api/documents/{document.Id}/publish/complete");
        await owner.SendAsync(HttpMethod.Post, path, new { role = "owner" }).ShouldBeProblemAsync(400, "validation_failed");
        await owner.SendAsync(HttpMethod.Post, path, new { role = "admin" }).ShouldBeProblemAsync(400, "validation_failed");
        Assert.Empty(await ListInvitationsAsync(owner, document.Id));
    }

    [Theory]
    [InlineData("")]
    [InlineData("not a token")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")]
    public async Task UnknownTokensAreInvalid(string token)
    {
        using var guest = await app.CreateClient().RegisterAsync();

        await guest.SendAsync(HttpMethod.Post, "/api/invitations/preview", new { token }).ShouldBeProblemAsync(404, "invitation_invalid");
        await guest.AcceptAsync(token).ShouldBeProblemAsync(404, "invitation_invalid");
    }

    [Fact]
    public async Task DatabaseHoldsOnlyTheHashOfAToken()
    {
        using var owner = await app.CreateClient().RegisterAsync();
        var document = await owner.PublishAsync();
        var token = await owner.InviteAsync(document.Id, DocumentRole.Viewer);

        var stored = await app.QuerySqlAsync<string>($"SELECT i::text FROM invitations i WHERE document_id = '{document.Id}'");

        Assert.DoesNotContain(token, stored, StringComparison.Ordinal);
        Assert.Contains(Convert.ToHexStringLower(InvitationToken.TryHash(token)!), stored, StringComparison.Ordinal);
    }

    [Fact]
    public async Task RemovedMemberLosesEverythingAtOnceButTheirMarksStay()
    {
        var shared = await SharedDocument.CreateAsync(app);
        await shared.Reviewer.ApplyAsync(shared.Id, TestOperation.Note(body: "Still here"));

        Assert.Equal(HttpStatusCode.NoContent, (await RemoveAsync(shared.Owner, shared.Id, shared.Reviewer)).StatusCode);
        // Repeating it is harmless.
        Assert.Equal(HttpStatusCode.NoContent, (await RemoveAsync(shared.Owner, shared.Id, shared.Reviewer)).StatusCode);

        foreach (var path in new[] { "", "/file", "/snapshot", "/changes", "/members" })
        {
            await shared.Reviewer.GetAsync($"/api/documents/{shared.Id}{path}").ShouldBeProblemAsync(404, "document_unavailable");
        }

        Assert.Empty((await shared.Reviewer.GetAsync<DocumentListResponse>("/api/documents")).Documents);
        var mark = Assert.Single((await shared.Viewer.GetSnapshotAsync(shared.Id)).Annotations);
        Assert.Equal(("Still here", "Reviewer"), (mark.Body, mark.AuthorName));
    }

    [Fact]
    public async Task OwnerCannotBeRemoved()
    {
        var shared = await SharedDocument.CreateAsync(app);

        await RemoveAsync(shared.Owner, shared.Id, shared.Owner).ShouldBeProblemAsync(409, "cannot_remove_owner");
    }

    [Fact]
    public async Task AcceptanceAndRevocationAtTheSameTimeAgreeOnOneOutcome()
    {
        using var owner = await app.CreateClient().RegisterAsync();
        var document = await owner.PublishAsync();
        for (var round = 0; round < 8; round++)
        {
            using var guest = await app.CreateClient().RegisterAsync();
            await guest.GetCsrfTokenAsync();
            var created = await owner.PostAsync<InvitationCreatedResponse>($"/api/documents/{document.Id}/invitations", new { role = "viewer" });

            var accepting = Task.Run(() => guest.AcceptAsync(created.Token), TestContext.Current.CancellationToken);
            var revoking = Task.Run(() => owner.SendAsync(HttpMethod.Delete, $"/api/documents/{document.Id}/invitations/{created.Invitation.Id}"), TestContext.Current.CancellationToken);
            var (accepted, revoked) = (await accepting, await revoking);

            ApiProblem refusal = accepted.IsSuccessStatusCode
                ? await revoked.ShouldBeProblemAsync(409, "invitation_not_pending")
                : await accepted.ShouldBeProblemAsync(410, "invitation_revoked");
            Assert.NotEmpty(refusal.Detail!);
            Assert.Equal(accepted.IsSuccessStatusCode, (await guest.GetAsync($"/api/documents/{document.Id}")).IsSuccessStatusCode);
        }
    }

    private static Task<InvitationPreviewResponse> PreviewAsync(ApiClient client, string token) =>
        client.PostAsync<InvitationPreviewResponse>("/api/invitations/preview", new { token });

    private static async Task<IReadOnlyList<InvitationDto>> ListInvitationsAsync(ApiClient owner, Guid documentId) =>
        (await owner.GetAsync<InvitationsResponse>($"/api/documents/{documentId}/invitations")).Invitations;

    private static Task<HttpResponseMessage> RemoveAsync(ApiClient owner, Guid documentId, ApiClient member) =>
        owner.SendAsync(HttpMethod.Delete, $"/api/documents/{documentId}/members/{member.User.Id}");
}
