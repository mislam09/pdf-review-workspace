using PdfReviewWorkspace.Api.Auth;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Sharing;

namespace PdfReviewWorkspace.Tests.Unit;

public sealed class InputRulesTests
{
    [Theory]
    [InlineData("abc", "A", "1234567890", new string[0])]
    [InlineData("a.b-c_D9", "Zoë 審閲者 🙂", "spaces are fine", new string[0])]
    [InlineData("ab", "A", "1234567890", new[] { "username" })]
    [InlineData("name with space", "A", "1234567890", new[] { "username" })]
    [InlineData("müller", "A", "1234567890", new[] { "username" })]
    [InlineData("abc\n", "A", "1234567890", new[] { "username" })]
    [InlineData("abc", "   ", "1234567890", new[] { "displayName" })]
    [InlineData("abc", "two\nlines", "1234567890", new[] { "displayName" })]
    [InlineData("", "", "short", new[] { "displayName", "password", "username" })]
    public void AccountFieldsAreChecked(string username, string displayName, string password, string[] fieldsWithErrors) =>
        Assert.Equal(fieldsWithErrors, CredentialRules.Validate(username, displayName, password).Keys.Order());

    [Fact]
    public void AccountFieldLengthsAreLimited()
    {
        Assert.Empty(CredentialRules.Validate(new string('a', 32), new string('a', 60), new string('a', 128)));
        Assert.Equal(3, CredentialRules.Validate(new string('a', 33), new string('a', 61), new string('a', 129)).Count);
    }

    [Theory]
    [InlineData("report.pdf", "report.pdf")]
    [InlineData("../../etc/passwd", "passwd")]
    [InlineData(@"C:\Users\me\Entwurf ß.pdf", "Entwurf ß.pdf")]
    [InlineData("line\r\nbreak.pdf", "linebreak.pdf")]
    [InlineData("\u202Efdp.tfard\u2066.pdf", "fdp.tfard.pdf")]
    [InlineData("\u202A\u2069", null)]
    [InlineData("folder/", null)]
    [InlineData("..", null)]
    [InlineData("  ", null)]
    [InlineData("nul\0.pdf", null)]
    public void OriginalNameKeepsOnlyTheLastSegment(string sent, string? stored) =>
        Assert.Equal(stored, DocumentNames.NormalizeOriginalName(sent));

    [Theory]
    [InlineData("  Draft 2  ", "Draft 2")]
    [InlineData("\u2067 Draft\u202E 3\u202C", "Draft 3")]
    [InlineData("עברית\u200F (2)", "עברית\u200F (2)")]
    [InlineData("\u202E", null)]
    [InlineData("", null)]
    [InlineData("a\tb", null)]
    public void TitleIsTrimmedAndSingleLine(string sent, string? stored) => Assert.Equal(stored, DocumentNames.NormalizeTitle(sent));

    [Fact]
    public void TextThatPostgreSqlCannotStoreIsRecognized()
    {
        const char high = '\ud83d';
        const char low = '\ude42';

        Assert.True(PlainText.IsStorable($"smile {high}{low}\n"));
        Assert.False(PlainText.IsStorable($"cut off {high}"));
        Assert.False(PlainText.IsStorable($"{low}{high} swapped"));
        Assert.False(PlainText.IsStorable("nul \0"));
        Assert.False(PlainText.IsSingleLine("two\nlines"));
    }

    [Fact]
    public void InvitationTokensAreLongRandomAndUrlSafe()
    {
        var tokens = Enumerable.Range(0, 50).Select(_ => InvitationToken.Create()).ToList();

        Assert.Equal(50, tokens.Distinct().Count());
        Assert.All(tokens, token => Assert.Matches("^[A-Za-z0-9_-]{43}$", token));
        Assert.All(tokens, token => Assert.Equal(32, InvitationToken.TryHash(token)!.Length));
    }

    [Theory]
    [InlineData("")]
    [InlineData("short")]
    [InlineData("not base64url!not base64url!not base64url!!")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")]
    public void OtherTextIsNotAToken(string text) => Assert.Null(InvitationToken.TryHash(text));

    [Fact]
    public void ForwardedHeadersAreOnlyTrustedFromConfiguredProxies()
    {
        Assert.Null(new HostingOptions().CreateForwardedHeadersOptions());

        var options = new HostingOptions { KnownProxies = ["10.0.0.5"], KnownNetworks = ["172.20.0.0/16"] }.CreateForwardedHeadersOptions()!;

        Assert.Equal(["10.0.0.5"], options.KnownProxies.Select(proxy => proxy.ToString()));
        Assert.Equal(["172.20.0.0/16"], options.KnownIPNetworks.Select(network => network.ToString()));
    }

    [Theory]
    [InlineData("https://review.example.org", "10.0.0.5", "10.0.0.0/8", true)]
    [InlineData("https://review.example.org/", "10.0.0.5", "10.0.0.0/8", false)]
    [InlineData("review.example.org", "10.0.0.5", "10.0.0.0/8", false)]
    [InlineData("https://review.example.org", "proxy", "10.0.0.0/8", false)]
    [InlineData("https://review.example.org", "10.0.0.5", "10.0.0.0", false)]
    public void HostingSettingsAreValidated(string origin, string proxy, string network, bool valid) =>
        Assert.Equal(valid, new HostingOptions { AllowedOrigins = [origin], KnownProxies = [proxy], KnownNetworks = [network] }.IsValid());
}
