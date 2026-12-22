using System.Text;
using PdfReviewWorkspace.Api.Documents.Inspection;
using PdfReviewWorkspace.Tests.Support;

namespace PdfReviewWorkspace.Tests.Unit;

public sealed class PdfInspectorTests
{
    private const int MaxPages = 250;

    public static TheoryData<string> FixturesWithKnownPages =>
        [.. RepositoryFiles.FixtureManifest.EnumerateObject().Where(file => file.Value.TryGetProperty("pages", out _)).Select(file => file.Name)];

    [Theory]
    [MemberData(nameof(FixturesWithKnownPages))]
    public void PageBoxesMatchTheFixtureManifestWhateverTheRotation(string fixture)
    {
        var expected = RepositoryFiles.FixtureManifest.GetProperty(fixture).GetProperty("pages").EnumerateArray()
            .SelectMany(page => page.GetProperty("cropBox").EnumerateArray().Select(number => number.GetDouble()))
            .ToArray();

        var inspection = PdfInspector.Inspect(RepositoryFiles.ReadPdf(fixture), MaxPages);

        Assert.Equal(PdfVerdict.Accepted, inspection.Verdict);
        Assert.Equal(expected, inspection.PageBoxes);
    }

    [Theory]
    [InlineData("pages-250.pdf", PdfVerdict.Accepted)]
    [InlineData("pages-251.pdf", PdfVerdict.TooManyPages)]
    [InlineData("active-content.pdf", PdfVerdict.Accepted)]
    [InlineData("signature-field.pdf", PdfVerdict.Accepted)]
    [InlineData("encrypted-user-password.pdf", PdfVerdict.Encrypted)]
    [InlineData("encrypted-owner-only.pdf", PdfVerdict.Encrypted)]
    [InlineData("corrupt.pdf", PdfVerdict.Invalid)]
    [InlineData("not-a-pdf.pdf", PdfVerdict.Invalid)]
    [InlineData("empty.pdf", PdfVerdict.Invalid)]
    public void VerdictFitsTheFile(string fixture, PdfVerdict verdict) =>
        Assert.Equal(verdict, PdfInspector.Inspect(RepositoryFiles.ReadPdf(fixture), MaxPages).Verdict);

    // The expected values are what PDF.js reports as page.view for the same dictionaries.
    [Theory]
    [InlineData("/MediaBox[0 0 612 792]/CropBox[10 20 200 300]", "", new double[] { 10, 20, 200, 300 })]
    [InlineData("/MediaBox[0 0 612 792]/CropBox[10 20 200 300]/Rotate 90", "/CropBox[30 40 100 100]", new double[] { 30, 40, 100, 100 })]
    [InlineData("", "/MediaBox[300 400 0 0]", new double[] { 0, 0, 300, 400 })]
    [InlineData("", "/MediaBox[0 0 300 400]/CropBox[-50 -50 900 200]", new double[] { 0, 0, 300, 200 })]
    [InlineData("", "/MediaBox[0 0 300 400]/CropBox[500 500 600 600]", new double[] { 0, 0, 300, 400 })]
    [InlineData("", "/MediaBox[0 0 300 400]/CropBox[10 10 10 200]", new double[] { 0, 0, 300, 400 })]
    [InlineData("", "", new double[] { 0, 0, 612, 792 })]
    public void MissingInheritedAndOddBoxesFollowPdfJs(string treeEntries, string pageEntries, double[] expected)
    {
        var inspection = PdfInspector.Inspect(HandmadePdf.OnePage(treeEntries, pageEntries), MaxPages);

        Assert.Equal(PdfVerdict.Accepted, inspection.Verdict);
        Assert.Equal(expected, inspection.PageBoxes);
    }

    public static TheoryData<string, string> Damages => new()
    {
        { "%PDF-1.7\n", "%PDF-1.7\n%inserted later, so every offset in the table is wrong\n" },
        { "%PDF-1.7\n", "junk before the header\n%PDF-1.7\n" },
        { "startxref\n", "startxref\n9" },
        { "xref\n0 4\n", "" },
    };

    [Theory]
    [MemberData(nameof(Damages))]
    public void DamagedCrossReferencesAreRepaired(string original, string damaged)
    {
        var pdf = Encoding.Latin1.GetString(HandmadePdf.OnePage("", "/MediaBox[0 0 300 400]"));

        var inspection = PdfInspector.Inspect(Encoding.Latin1.GetBytes(pdf.Replace(original, damaged, StringComparison.Ordinal)), MaxPages);

        Assert.Equal(PdfVerdict.Accepted, inspection.Verdict);
        Assert.Equal([0, 0, 300, 400], inspection.PageBoxes);
    }

    [Fact]
    public void DocumentWithoutPagesIsInvalid() => Assert.Equal(
        PdfVerdict.Invalid,
        PdfInspector.Inspect(HandmadePdf.Build("<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[]/Count 0>>"), MaxPages).Verdict);
}
