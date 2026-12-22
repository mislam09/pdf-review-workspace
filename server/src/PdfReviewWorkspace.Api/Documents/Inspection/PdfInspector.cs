using UglyToad.PdfPig;
using UglyToad.PdfPig.Content;
using UglyToad.PdfPig.Exceptions;
using UglyToad.PdfPig.Outline.Destinations;
using UglyToad.PdfPig.Tokens;

namespace PdfReviewWorkspace.Api.Documents.Inspection;

/// <summary>
/// Reads the structure of a PDF: is it readable, unencrypted, within the page limit, and where is
/// the visible area of each page. Page contents are never decoded, so fonts and images cost nothing.
/// </summary>
public static class PdfInspector
{
    /// <summary>What PDF.js assumes for a page that declares no usable MediaBox.</summary>
    private static readonly PageBox UsLetter = new(0, 0, 612, 792);

    /// <summary>Real page trees are a few levels deep. The bound stops a tree that refers back to itself.</summary>
    private const int MaxTreeDepth = 64;

    public static PdfInspection Inspect(byte[] file, int maxPages)
    {
        try
        {
            // Lenient parsing repairs damaged cross-reference tables, as PDF.js does. A stricter
            // server would refuse files the reader has just opened without trouble.
            using var pdf = PdfDocument.Open(file, new ParsingOptions { UseLenientParsing = true });
            if (pdf.IsEncrypted)
            {
                return PdfInspection.Rejected(PdfVerdict.Encrypted);
            }

            if (pdf.NumberOfPages == 0)
            {
                return PdfInspection.Rejected(PdfVerdict.Invalid);
            }

            if (pdf.NumberOfPages > maxPages)
            {
                return PdfInspection.Rejected(PdfVerdict.TooManyPages);
            }

            return ReadPageBoxes(pdf);
        }
        catch (PdfDocumentEncryptedException)
        {
            return PdfInspection.Rejected(PdfVerdict.Encrypted);
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            // PdfPig reports malformed input with many exception types, including index and cast errors.
            // Whichever it was, the file is unusable. Encryption schemes it does not know also end up
            // here, and those files still name their encryption dictionary in plain text.
            var isEncrypted = file.AsSpan().IndexOf("/Encrypt"u8) >= 0;
            return PdfInspection.Rejected(isEncrypted ? PdfVerdict.Encrypted : PdfVerdict.Invalid);
        }
    }

    private static PdfInspection ReadPageBoxes(PdfDocument pdf)
    {
        pdf.AddPageFactory(new PageDictionaryFactory());
        var boxes = new List<PageBox>(pdf.NumberOfPages);
        for (var number = 1; number <= pdf.NumberOfPages; number++)
        {
            var page = pdf.GetPage<PageDictionary>(number).Value;
            if (page.Data.Count == 0)
            {
                // Lenient parsing stands in an empty dictionary for a page object it could not read.
                return PdfInspection.Rejected(PdfVerdict.Invalid);
            }

            boxes.Add(VisibleArea(pdf, page));
        }

        return new PdfInspection(PdfVerdict.Accepted, PageBox.ToFlatArray(boxes));
    }

    /// <summary>
    /// CropBox ∩ MediaBox with the same fallbacks as PDF.js, so that client and server agree on
    /// what "on the page" means. PdfPig's own <c>Page.CropBox</c> is not used because it ignores a
    /// CropBox inherited from the page tree.
    /// </summary>
    private static PageBox VisibleArea(PdfDocument pdf, DictionaryToken page)
    {
        var mediaBox = FindInheritedBox(pdf, page, NameToken.MediaBox) ?? UsLetter;
        var cropBox = FindInheritedBox(pdf, page, NameToken.CropBox) ?? mediaBox;
        var visible = cropBox.Intersect(mediaBox);
        return visible.IsEmpty ? mediaBox : visible;
    }

    private static PageBox? FindInheritedBox(PdfDocument pdf, DictionaryToken page, NameToken name)
    {
        IToken? node = page;
        for (var depth = 0; depth < MaxTreeDepth && Resolve(pdf, node) is DictionaryToken dictionary; depth++)
        {
            if (dictionary.TryGet(name, out var value))
            {
                return ReadBox(pdf, value);
            }

            node = dictionary.TryGet(NameToken.Parent, out var parent) ? parent : null;
        }

        return null;
    }

    private static PageBox? ReadBox(PdfDocument pdf, IToken value)
    {
        if (Resolve(pdf, value) is not ArrayToken { Length: 4 } array)
        {
            return null;
        }

        var numbers = array.Data.Select(item => Resolve(pdf, item)).OfType<NumericToken>().Select(number => number.Double).ToArray();
        if (numbers.Length != 4 || !numbers.All(double.IsFinite))
        {
            return null;
        }

        // A box may name any two opposite corners.
        var box = new PageBox(
            Math.Min(numbers[0], numbers[2]),
            Math.Min(numbers[1], numbers[3]),
            Math.Max(numbers[0], numbers[2]),
            Math.Max(numbers[1], numbers[3]));
        return box.IsEmpty ? null : box;
    }

    private static IToken? Resolve(PdfDocument pdf, IToken? token)
    {
        for (var hops = 0; token is IndirectReferenceToken reference; hops++)
        {
            if (hops == MaxTreeDepth)
            {
                return null;
            }

            token = pdf.Structure.GetObject(reference.Data)?.Data;
        }

        return token;
    }

    private sealed record PageDictionary(DictionaryToken Value);

    /// <summary>Hands out the raw page dictionary. PdfPig's default factory would parse the page content as well.</summary>
    private sealed class PageDictionaryFactory : IPageFactory<PageDictionary>
    {
        public PageDictionary Create(int number, DictionaryToken dictionary, PageTreeMembers pageTreeMembers, NamedDestinations namedDestinations) =>
            new(dictionary);
    }
}
