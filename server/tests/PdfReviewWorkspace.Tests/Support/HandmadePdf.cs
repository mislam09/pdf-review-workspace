using System.Globalization;
using System.Text;

namespace PdfReviewWorkspace.Tests.Support;

/// <summary>Writes small PDFs object by object, for structures that no PDF library would produce.</summary>
public static class HandmadePdf
{
    /// <summary>Builds a file from object bodies. Object 1 has to be the catalog.</summary>
    public static byte[] Build(params string[] objects)
    {
        var text = new StringBuilder("%PDF-1.7\n");
        var offsets = new List<int>();
        for (var i = 0; i < objects.Length; i++)
        {
            offsets.Add(text.Length);
            text.Append(CultureInfo.InvariantCulture, $"{i + 1} 0 obj\n{objects[i]}\nendobj\n");
        }

        var tableOffset = text.Length;
        text.Append(CultureInfo.InvariantCulture, $"xref\n0 {objects.Length + 1}\n0000000000 65535 f \n");
        offsets.ForEach(offset => text.Append(CultureInfo.InvariantCulture, $"{offset:D10} 00000 n \n"));
        text.Append(CultureInfo.InvariantCulture, $"trailer\n<</Size {objects.Length + 1}/Root 1 0 R>>\nstartxref\n{tableOffset}\n%%EOF\n");
        return Encoding.Latin1.GetBytes(text.ToString());
    }

    /// <summary>One page. The arguments are put into the page tree node and the page dictionary.</summary>
    public static byte[] OnePage(string treeEntries, string pageEntries) => Build(
        "<</Type/Catalog/Pages 2 0 R>>",
        $"<</Type/Pages/Kids[3 0 R]/Count 1{treeEntries}>>",
        $"<</Type/Page/Parent 2 0 R{pageEntries}>>");

    /// <summary>The page list is an object that refers to itself. PdfPig follows it until the stack overflows.</summary>
    public static byte[] EndlessRecursion() => Build(
        "<</Type/Catalog/Pages 2 0 R>>",
        "<</Type/Pages/Kids 4 0 R/Count 1>>",
        "<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>",
        "4 0 R");

    /// <summary>A valid one-page file of exactly this many bytes. The padding is a stream that nothing refers to.</summary>
    public static byte[] OfSize(int size)
    {
        var padding = size - WithPadding(0).Length;
        var pdf = WithPadding(padding);
        // The length is written as a number too, so adding digits shifts the total by a few bytes.
        return pdf.Length == size ? pdf : WithPadding(padding - (pdf.Length - size));

        static byte[] WithPadding(int length) => Build(
            "<</Type/Catalog/Pages 2 0 R>>",
            "<</Type/Pages/Kids[3 0 R]/Count 1>>",
            "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>",
            $"<</Length {length}>>\nstream\n{new string('x', length)}\nendstream");
    }
}
