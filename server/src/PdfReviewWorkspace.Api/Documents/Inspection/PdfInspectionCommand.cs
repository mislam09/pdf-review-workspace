using System.Globalization;
using System.Text.Json;
using PdfReviewWorkspace.Api.Infrastructure;

namespace PdfReviewWorkspace.Api.Documents.Inspection;

/// <summary>
/// Child-process entry point: <c>inspect-pdf &lt;file&gt; &lt;max pages&gt; &lt;time limit in ms&gt;</c>.
/// Prints a <see cref="PdfInspection"/> as JSON.
/// </summary>
public static class PdfInspectionCommand
{
    public const string Name = "inspect-pdf";

    private const int TimedOutExitCode = 3;

    public static int Run(string[] args)
    {
        var maxPages = int.Parse(args[2], CultureInfo.InvariantCulture);
        var timeLimit = int.Parse(args[3], CultureInfo.InvariantCulture);

        // The server ends this process when time is up. This is for the case where the server itself is gone by then.
        using var watchdog = new Timer(_ => Environment.Exit(TimedOutExitCode), null, timeLimit, Timeout.Infinite);

        var inspection = PdfInspector.Inspect(File.ReadAllBytes(args[1]), maxPages);
        Console.Out.Write(JsonSerializer.Serialize(inspection, ApiJson.Options));
        return 0;
    }
}
