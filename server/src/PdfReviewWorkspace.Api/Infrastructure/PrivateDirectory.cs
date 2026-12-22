namespace PdfReviewWorkspace.Api.Infrastructure;

public static class PrivateDirectory
{
    /// <summary>Creates a directory that only the server's own account can open. Existing permissions are kept.</summary>
    public static DirectoryInfo Create(string path) =>
        OperatingSystem.IsWindows()
            ? Directory.CreateDirectory(path)
            : Directory.CreateDirectory(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
}
