using PdfReviewWorkspace.Api.Documents;

namespace PdfReviewWorkspace.Tests.Support;

/// <summary>A published document with one member in every role and a signed-in stranger.</summary>
public sealed record SharedDocument(Guid Id, ApiClient Owner, ApiClient Reviewer, ApiClient Viewer, ApiClient Outsider)
{
    public static async Task<SharedDocument> CreateAsync(TestApp app, string fixture = "text-mixed-sizes.pdf")
    {
        var clients = await Task.WhenAll(
            app.CreateClient().RegisterAsync("Owner"),
            app.CreateClient().RegisterAsync("Reviewer"),
            app.CreateClient().RegisterAsync("Viewer"),
            app.CreateClient().RegisterAsync("Outsider"));
        var (owner, reviewer, viewer, outsider) = (clients[0], clients[1], clients[2], clients[3]);
        var document = await owner.PublishAsync(fixture);
        await JoinAsync(owner, reviewer, document.Id, DocumentRole.Reviewer);
        await JoinAsync(owner, viewer, document.Id, DocumentRole.Viewer);
        return new SharedDocument(document.Id, owner, reviewer, viewer, outsider);
    }

    public static async Task JoinAsync(ApiClient owner, ApiClient guest, Guid documentId, DocumentRole role)
    {
        var token = await owner.InviteAsync(documentId, role);
        (await guest.AcceptAsync(token)).EnsureSuccessStatusCode();
    }
}
