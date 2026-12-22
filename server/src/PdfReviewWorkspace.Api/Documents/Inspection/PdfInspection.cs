namespace PdfReviewWorkspace.Api.Documents.Inspection;

public enum PdfVerdict
{
    Accepted,
    Invalid,
    Encrypted,
    TooManyPages,
}

/// <summary>What the server learned about an uploaded file. <see cref="PageBoxes"/> is empty unless it was accepted.</summary>
public sealed record PdfInspection(PdfVerdict Verdict, double[] PageBoxes)
{
    public static PdfInspection Rejected(PdfVerdict verdict) => new(verdict, []);
}
