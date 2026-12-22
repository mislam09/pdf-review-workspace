using System.Security.Cryptography;
using System.Text.Json;

namespace PdfReviewWorkspace.Tests.Support;

/// <summary>Files that the server tests share with the client tests.</summary>
public static class RepositoryFiles
{
    private static readonly string Root = FindRoot();

    public static string ContractSamples { get; } = Path.Combine(Root, "contracts", "v1");

    public static JsonElement FixtureManifest { get; } =
        JsonDocument.Parse(File.ReadAllBytes(Path.Combine(Root, "tests", "fixtures", "manifest.json"))).RootElement;

    public static byte[] ReadPdf(string name) => File.ReadAllBytes(Path.Combine(Root, "tests", "fixtures", "pdf", name));

    public static string Sha256(byte[] bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes));

    private static string FindRoot()
    {
        for (var directory = new DirectoryInfo(AppContext.BaseDirectory); directory is not null; directory = directory.Parent)
        {
            if (Directory.Exists(Path.Combine(directory.FullName, "contracts", "v1")))
            {
                return directory.FullName;
            }
        }

        throw new DirectoryNotFoundException("The tests have to run from inside the repository.");
    }
}
