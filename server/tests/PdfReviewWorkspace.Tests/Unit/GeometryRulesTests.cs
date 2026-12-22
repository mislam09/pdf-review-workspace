using PdfReviewWorkspace.Api.Documents.Inspection;
using PdfReviewWorkspace.Api.Review;
using PdfReviewWorkspace.Tests.Support;

namespace PdfReviewWorkspace.Tests.Unit;

public sealed class GeometryRulesTests
{
    private static readonly PageBox Letter = new(0, 0, 612, 792);

    /// <summary>The crop box of the rotated fixture pages, which does not start at the origin.</summary>
    private static readonly PageBox Cropped = new(50, 70, 550, 730);

    private static readonly PageBox NegativeOrigin = new(-100, -50, 400, 450);

    [Theory]
    [InlineData(0, 0, true)]
    [InlineData(612, 792, true)]
    [InlineData(-1, 793, true)]
    [InlineData(-1.01, 100, false)]
    [InlineData(100, 793.01, false)]
    [InlineData(double.NaN, 100, false)]
    [InlineData(100, double.PositiveInfinity, false)]
    [InlineData(double.NegativeInfinity, 100, false)]
    public void NoteHasToBeOnThePageWithinOnePoint(double x, double y, bool accepted) =>
        Assert.Equal(accepted, GeometryRules.FindProblem(new NoteGeometry(new PdfPoint(x, y)), Letter) is null);

    [Fact]
    public void BoundsFollowTheCropBoxAndNotTheOrigin()
    {
        Assert.NotNull(GeometryRules.FindProblem(new NoteGeometry(new PdfPoint(20, 20)), Cropped));
        Assert.Null(GeometryRules.FindProblem(new NoteGeometry(new PdfPoint(540, 720)), Cropped));
        Assert.Null(GeometryRules.FindProblem(new NoteGeometry(new PdfPoint(-90, -40)), NegativeOrigin));
        Assert.NotNull(GeometryRules.FindProblem(new NoteGeometry(new PdfPoint(500, 100)), NegativeOrigin));
    }

    [Theory]
    [InlineData(0.5, 0.5, true)]
    [InlineData(0.49, 10, false)]
    [InlineData(10, 0.49, false)]
    [InlineData(10, 0, false)]
    public void SidesNeedAMinimumLength(double width, double height, bool accepted) =>
        // The odd offset makes sure that rounding in the subtraction does not decide the result.
        Assert.Equal(accepted, GeometryRules.FindProblem(new AreaGeometry(Rectangle(100.7, 200.3, 100.7 + width, 200.3 + height)), Letter) is null);

    [Fact]
    public void CornersOfARotatedPageAreAccepted()
    {
        // Reader order on a page with /Rotate 90: the displayed top left is the user-space bottom left.
        var quad = new Quad(new PdfPoint(130, 110), new PdfPoint(130, 230), new PdfPoint(144, 230), new PdfPoint(144, 110));

        Assert.Null(GeometryRules.FindProblem(new AreaGeometry(quad), Cropped));
    }

    [Fact]
    public void QuadFoldedOntoItselfIsRefused()
    {
        var bowTie = new Quad(new PdfPoint(100, 200), new PdfPoint(200, 200), new PdfPoint(100, 100), new PdfPoint(200, 100));

        Assert.NotNull(GeometryRules.FindProblem(new AreaGeometry(bowTie), Letter));
    }

    [Theory]
    [InlineData(0, false)]
    [InlineData(1, true)]
    [InlineData(200, true)]
    [InlineData(201, false)]
    public void HighlightHasOneToTwoHundredQuads(int count, bool accepted)
    {
        var quads = Enumerable.Repeat(Rectangle(60, 660, 300, 680), count).ToList();

        Assert.Equal(accepted, GeometryRules.FindProblem(new HighlightGeometry(quads), Letter) is null);
    }

    [Fact]
    public void OneBadQuadSpoilsTheHighlight() =>
        Assert.NotNull(GeometryRules.FindProblem(new HighlightGeometry([Rectangle(60, 660, 300, 680), Rectangle(60, 660, 900, 680)]), Letter));

    private static Quad Rectangle(double left, double bottom, double right, double top)
    {
        var n = TestOperation.Rectangle(left, bottom, right, top);
        return new Quad(new PdfPoint(n[0], n[1]), new PdfPoint(n[2], n[3]), new PdfPoint(n[4], n[5]), new PdfPoint(n[6], n[7]));
    }
}
