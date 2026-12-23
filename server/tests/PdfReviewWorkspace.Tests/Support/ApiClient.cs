using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing.Handlers;
using PdfReviewWorkspace.Api.Auth;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Review;
using PdfReviewWorkspace.Api.Sharing;

namespace PdfReviewWorkspace.Tests.Support;

/// <summary>
/// One browser: it has its own cookies, and it fetches and sends the antiforgery token the way the
/// real client does.
/// </summary>
public sealed class ApiClient : IDisposable
{
    public const string Password = "correct horse battery";

    /// <summary>Bodies above this size wait for the server's go-ahead, so that a refusal arrives before the body is on its way.</summary>
    private const int LargeBodyBytes = 64 * 1024;

    private readonly HttpClient http;
    private string? csrfToken;

    public ApiClient(TestApp app, Uri address)
    {
        http = new HttpClient(new CookieContainerHandler(Cookies) { InnerHandler = app.CreateHandler() })
        {
            BaseAddress = address,
            Timeout = TimeSpan.FromMinutes(2),
        };
    }

    public CookieContainer Cookies { get; } = new();

    /// <summary>The account this client signed in with.</summary>
    public UserDto User { get; private set; } = null!;

    /// <summary>Someone else who got hold of this browser's cookies. What happens to the cookies here later does not reach the copy.</summary>
    public ApiClient WithStolenCookiesOf(ApiClient victim)
    {
        Cookies.Add(victim.Cookies.GetAllCookies());
        return this;
    }

    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    public void Dispose() => http.Dispose();

    /// <summary>Creates an account with a unique name and stays signed in.</summary>
    public async Task<ApiClient> RegisterAsync(string displayName = "Someone")
    {
        var username = $"u{Guid.NewGuid():N}"[..20];
        var session = await PostAsync<SessionResponse>("/api/auth/register", new { username, displayName, password = Password });
        User = session.User!;
        return this;
    }

    public async Task<HttpResponseMessage> LoginAsync(string username, string password)
    {
        var response = await SendAsync(HttpMethod.Post, "/api/auth/login", new { username, password });
        if (response.IsSuccessStatusCode)
        {
            User = (await ReadAsync<SessionResponse>(response)).User!;
        }

        return response;
    }

    public Task<HttpResponseMessage> GetAsync(string path) => http.GetAsync(path, Cancellation);

    public async Task<T> GetAsync<T>(string path) => await ReadAsync<T>(await GetAsync(path));

    public async Task<T> PostAsync<T>(string path, object? body = null) => await ReadAsync<T>(await SendAsync(HttpMethod.Post, path, body));

    /// <summary>Sends a request with a valid antiforgery token.</summary>
    public async Task<HttpResponseMessage> SendAsync(HttpMethod method, string path, object? body = null)
    {
        var content = body as HttpContent ?? (body is null ? null : JsonContent.Create(body, options: ApiJson.Options));
        if (content is JsonContent)
        {
            // Serializes now, because the length is only known afterwards.
            await content.LoadIntoBufferAsync(Cancellation);
        }

        using var request = new HttpRequestMessage(method, path) { Content = content };
        if (content?.Headers.ContentLength > LargeBodyBytes)
        {
            request.Headers.ExpectContinue = true;
        }

        request.Headers.Add(AntiforgeryHeader.Name, await GetCsrfTokenAsync());
        return await SendRawAsync(request);
    }

    /// <summary>Sends a request exactly as given, apart from the cookies.</summary>
    public async Task<HttpResponseMessage> SendRawAsync(HttpRequestMessage request, CancellationToken? cancellation = null)
    {
        var response = await http.SendAsync(request, cancellation ?? Cancellation);
        if (request.RequestUri!.ToString().Contains("/api/auth/", StringComparison.Ordinal))
        {
            // Tokens are bound to the signed-in user, so signing in or out makes the old one useless.
            csrfToken = null;
        }

        return response;
    }

    public async Task<string> GetCsrfTokenAsync() =>
        csrfToken ??= (await GetAsync<AntiforgeryResponse>("/api/auth/antiforgery")).Token;

    public async Task<HttpResponseMessage> UploadAsync(byte[] pdf, Guid? publishKey = null, string? sha256 = null, string title = "Draft", string originalName = "draft.pdf")
    {
        using var form = UploadForm(new Dictionary<string, string>
        {
            ["publishKey"] = (publishKey ?? Guid.NewGuid()).ToString(),
            ["title"] = title,
            ["originalName"] = originalName,
            ["sha256"] = sha256 ?? RepositoryFiles.Sha256(pdf),
        }, new ByteArrayContent(pdf));
        return await SendAsync(HttpMethod.Post, "/api/documents", form);
    }

    public static MultipartFormDataContent UploadForm(IReadOnlyDictionary<string, string> fields, HttpContent? file)
    {
        var form = new MultipartFormDataContent();
        foreach (var (name, value) in fields)
        {
            form.Add(new StringContent(value, Encoding.UTF8), name);
        }

        if (file is not null)
        {
            file.Headers.ContentType = new MediaTypeHeaderValue("application/pdf");
            form.Add(file, "file", "blob");
        }

        return form;
    }

    /// <summary>Uploads a fixture and marks its publication as complete.</summary>
    public async Task<DocumentDto> PublishAsync(string fixture = "text-mixed-sizes.pdf")
    {
        var document = await ReadAsync<DocumentDto>(await UploadAsync(RepositoryFiles.ReadPdf(fixture)));
        return await PostAsync<DocumentDto>($"/api/documents/{document.Id}/publish/complete");
    }

    public async Task<OperationsResponse> ApplyAsync(Guid documentId, params TestOperation[] operations) =>
        await ReadAsync<OperationsResponse>(await SendOperationsAsync(documentId, operations));

    public Task<HttpResponseMessage> SendOperationsAsync(Guid documentId, params TestOperation[] operations) =>
        SendAsync(HttpMethod.Post, $"/api/documents/{documentId}/operations", new { operations });

    public Task<SnapshotResponse> GetSnapshotAsync(Guid documentId) => GetAsync<SnapshotResponse>($"/api/documents/{documentId}/snapshot");

    public Task<ChangesResponse> GetChangesAsync(Guid documentId, long after = 0, int limit = 500) =>
        GetAsync<ChangesResponse>($"/api/documents/{documentId}/changes?after={after}&limit={limit}");

    public async Task<string> InviteAsync(Guid documentId, DocumentRole role) =>
        (await PostAsync<InvitationCreatedResponse>($"/api/documents/{documentId}/invitations", new { role })).Token;

    public Task<HttpResponseMessage> AcceptAsync(string token) => SendAsync(HttpMethod.Post, "/api/invitations/accept", new { token });

    public static async Task<T> ReadAsync<T>(HttpResponseMessage response)
    {
        var body = await response.Content.ReadAsStringAsync(Cancellation);
        Assert.True(response.IsSuccessStatusCode, $"{response.RequestMessage?.Method} {response.RequestMessage?.RequestUri} answered {(int)response.StatusCode}: {body}");
        return JsonSerializer.Deserialize<T>(body, ApiJson.Options)!;
    }
}
