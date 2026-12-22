namespace PdfReviewWorkspace.Api.Documents.Inspection;

/// <summary>A normalized rectangle in PDF user space, before any page rotation.</summary>
public readonly record struct PageBox(double Left, double Bottom, double Right, double Top)
{
    private const int NumbersPerBox = 4;

    public bool IsEmpty => !(Right > Left && Top > Bottom);

    public PageBox Intersect(PageBox other) => new(
        Math.Max(Left, other.Left),
        Math.Max(Bottom, other.Bottom),
        Math.Min(Right, other.Right),
        Math.Min(Top, other.Top));

    /// <summary>True when the point lies inside the box or at most <paramref name="tolerance"/> outside it.</summary>
    public bool Contains(double x, double y, double tolerance) =>
        x >= Left - tolerance && x <= Right + tolerance && y >= Bottom - tolerance && y <= Top + tolerance;

    public static double[] ToFlatArray(IReadOnlyList<PageBox> boxes) =>
        [.. boxes.SelectMany(box => new[] { box.Left, box.Bottom, box.Right, box.Top })];

    public static IReadOnlyList<PageBox> FromFlatArray(double[] numbers) =>
        [.. numbers.Chunk(NumbersPerBox).Select(box => new PageBox(box[0], box[1], box[2], box[3]))];
}
