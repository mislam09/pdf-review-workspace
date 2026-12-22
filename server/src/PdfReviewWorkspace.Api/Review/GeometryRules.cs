using PdfReviewWorkspace.Api.Documents.Inspection;

namespace PdfReviewWorkspace.Api.Review;

/// <summary>Decides whether a shape is a usable mark on a given page.</summary>
public static class GeometryRules
{
    public const int MaxQuadsPerHighlight = 200;

    /// <summary>How far outside the visible page a corner may lie, in points. Allows for rounding on the client.</summary>
    public const double PageTolerance = 1;

    /// <summary>Shortest accepted side of a quad, in points.</summary>
    public const double MinQuadSide = 0.5;

    /// <summary>Keeps a side of exactly the minimum length from failing because of floating-point subtraction.</summary>
    private const double Rounding = 1e-6;

    /// <summary>Returns what is wrong with the shape, or null when it is acceptable.</summary>
    public static string? FindProblem(AnnotationGeometry geometry, PageBox page) => geometry switch
    {
        HighlightGeometry { Quads.Count: 0 or > MaxQuadsPerHighlight } => $"A highlight needs 1 to {MaxQuadsPerHighlight} text areas.",
        HighlightGeometry highlight => highlight.Quads.Select(quad => FindProblem(quad, page)).FirstOrDefault(problem => problem is not null),
        AreaGeometry area => FindProblem(area.Quad, page),
        NoteGeometry note => IsOnPage(note.Point, page) ? null : OffPage,
        _ => throw new ArgumentOutOfRangeException(nameof(geometry)),
    };

    private const string OffPage = "The mark lies outside the page.";

    private static string? FindProblem(Quad quad, PageBox page)
    {
        var corners = quad.Corners;
        if (!corners.All(corner => IsOnPage(corner, page)))
        {
            return OffPage;
        }

        // A quad folded onto itself has long sides but covers nothing, so the area is checked too.
        var shortestSide = corners.Select((corner, i) => Distance(corner, corners[(i + 1) % corners.Length])).Min();
        return shortestSide < MinQuadSide - Rounding || Area(corners) < MinQuadSide * MinQuadSide / 2
            ? "The marked area is too small."
            : null;
    }

    /// <summary>NaN and infinity fail these comparisons, so the page check also guarantees finite numbers.</summary>
    private static bool IsOnPage(PdfPoint point, PageBox page) => page.Contains(point.X, point.Y, PageTolerance);

    private static double Distance(PdfPoint a, PdfPoint b) => double.Hypot(a.X - b.X, a.Y - b.Y);

    /// <summary>Shoelace formula.</summary>
    private static double Area(PdfPoint[] corners)
    {
        var twice = 0.0;
        for (var i = 0; i < corners.Length; i++)
        {
            var next = corners[(i + 1) % corners.Length];
            twice += (corners[i].X * next.Y) - (next.X * corners[i].Y);
        }

        return Math.Abs(twice) / 2;
    }
}
