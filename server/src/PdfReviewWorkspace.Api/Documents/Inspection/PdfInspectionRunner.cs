using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Extensions.Options;
using PdfReviewWorkspace.Api.Infrastructure;

namespace PdfReviewWorkspace.Api.Documents.Inspection;

/// <summary>
/// Inspects uploaded files in short-lived child processes. A crafted PDF can send the parser into
/// unbounded recursion, and .NET ends the whole process on a stack overflow without any chance to
/// catch it. In a child process that costs one upload instead of the server, and it also makes the
/// time and memory limits enforceable, because a process can be killed while a thread cannot.
/// </summary>
public sealed partial class PdfInspectionRunner(IOptions<PdfInspectionOptions> options, ILogger<PdfInspectionRunner> logger) : IDisposable
{
    /// <summary>The child gets nothing else from the server's environment, which holds the database password.</summary>
    private static readonly string[] InheritedVariables = ["PATH", "HOME", "TMPDIR", "TEMP", "SystemRoot"];

    private readonly SemaphoreSlim slots = new(options.Value.MaxConcurrent);

    public async Task<PdfInspection> InspectAsync(string path, int maxPages, CancellationToken cancellationToken)
    {
        if (!await slots.WaitAsync(options.Value.TimeLimit, cancellationToken))
        {
            throw new ApiException(ApiProblem.RateLimited);
        }

        try
        {
            return await RunAsync(path, maxPages, cancellationToken);
        }
        finally
        {
            slots.Release();
        }
    }

    public void Dispose() => slots.Dispose();

    private async Task<PdfInspection> RunAsync(string path, int maxPages, CancellationToken cancellationToken)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(options.Value.TimeLimit);

        using var process = new Process { StartInfo = CreateStartInfo(path, maxPages) };
        process.Start();
        try
        {
            // Both pipes have to be read or a chatty child would block. The error output can quote
            // the file's content, so it is dropped rather than logged.
            var output = process.StandardOutput.ReadToEndAsync(timeout.Token);
            var errors = process.StandardError.BaseStream.CopyToAsync(Stream.Null, timeout.Token);
            await Task.WhenAll(output, errors, process.WaitForExitAsync(timeout.Token));
            if (process.ExitCode != 0)
            {
                LogFailed(process.ExitCode);
                return PdfInspection.Rejected(PdfVerdict.Invalid);
            }

            return JsonSerializer.Deserialize<PdfInspection>(await output, ApiJson.Options)
                ?? throw new InvalidOperationException("The PDF inspection process returned no result.");
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            LogTimedOut(options.Value.TimeLimit);
            return PdfInspection.Rejected(PdfVerdict.Invalid);
        }
        finally
        {
            if (!process.HasExited)
            {
                process.Kill();
                await process.WaitForExitAsync(CancellationToken.None);
            }
        }
    }

    private ProcessStartInfo CreateStartInfo(string path, int maxPages)
    {
        var start = new ProcessStartInfo
        {
            FileName = FindDotnetHost(),
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        start.ArgumentList.Add(typeof(PdfInspectionCommand).Assembly.Location);
        start.ArgumentList.Add(PdfInspectionCommand.Name);
        start.ArgumentList.Add(path);
        start.ArgumentList.Add(maxPages.ToString(CultureInfo.InvariantCulture));
        start.ArgumentList.Add(((int)options.Value.TimeLimit.TotalMilliseconds).ToString(CultureInfo.InvariantCulture));

        start.Environment.Clear();
        foreach (var name in InheritedVariables)
        {
            if (Environment.GetEnvironmentVariable(name) is { } value)
            {
                start.Environment[name] = value;
            }
        }

        // The runtime reads this setting as a hexadecimal number of bytes.
        start.Environment["DOTNET_GCHeapHardLimit"] = (options.Value.MemoryLimitMegabytes * 1024L * 1024L).ToString("x", CultureInfo.InvariantCulture);
        start.Environment["DOTNET_EnableDiagnostics"] = "0";
        start.Environment["DOTNET_NOLOGO"] = "1";
        return start;
    }

    /// <summary>The "dotnet" executable that belongs to the running runtime: {root}/shared/Microsoft.NETCore.App/{version}/.</summary>
    private static string FindDotnetHost()
    {
        var root = Path.GetFullPath(Path.Combine(RuntimeEnvironment.GetRuntimeDirectory(), "..", "..", ".."));
        return Path.Combine(root, OperatingSystem.IsWindows() ? "dotnet.exe" : "dotnet");
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "PDF inspection ended with exit code {ExitCode}; the file was rejected")]
    private partial void LogFailed(int exitCode);

    [LoggerMessage(Level = LogLevel.Warning, Message = "PDF inspection exceeded {TimeLimit}; the file was rejected")]
    private partial void LogTimedOut(TimeSpan timeLimit);
}
