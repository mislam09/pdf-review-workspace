using System.Buffers;
using System.Globalization;
using System.Security.Cryptography;
using Microsoft.Extensions.Options;
using PdfReviewWorkspace.Api.Infrastructure;

namespace PdfReviewWorkspace.Api.Documents;

/// <summary>
/// The original PDFs on disk, one file per document, named by document ID. No path ever contains
/// anything a client sent. Files are written once and never modified.
/// </summary>
public sealed class DocumentStorage
{
    private const int BufferSize = 81920;
    private const string PdfExtension = ".pdf";
    private const string UploadExtension = ".upload";

    private readonly string documentsPath;
    private readonly string uploadsPath;

    public DocumentStorage(IOptions<StorageOptions> options)
    {
        // Both directories share a root so that moving a finished upload is an atomic rename.
        documentsPath = PrivateDirectory.Create(Path.Combine(options.Value.RootPath, "documents")).FullName;
        uploadsPath = PrivateDirectory.Create(Path.Combine(options.Value.RootPath, "uploads")).FullName;
    }

    /// <summary>Copies an upload to a temporary file while hashing it. Throws when it is longer than <paramref name="maxBytes"/>.</summary>
    public async Task<TemporaryUpload> ReceiveAsync(Stream source, long maxBytes, CancellationToken cancellationToken)
    {
        var path = Path.Combine(uploadsPath, Guid.NewGuid().ToString("N") + UploadExtension);
        try
        {
            await using var target = new FileStream(path, CreatePrivateFile());
            var (size, sha256) = await CopyAsync(source, target, maxBytes, cancellationToken);

            // The database row will promise that these bytes exist, so they have to survive a power cut first.
            target.Flush(flushToDisk: true);
            return new TemporaryUpload(path, size, sha256);
        }
        catch
        {
            File.Delete(path);
            throw;
        }
    }

    /// <summary>Makes a finished upload the stored file of a document.</summary>
    public void Keep(TemporaryUpload upload, Guid documentId) => File.Move(upload.Path, PathOf(documentId), overwrite: false);

    public Stream OpenRead(Guid documentId) =>
        new FileStream(PathOf(documentId), FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete, BufferSize, useAsync: true);

    /// <summary>Removes a stored file. Does nothing when it is already gone.</summary>
    public void Delete(Guid documentId) => File.Delete(PathOf(documentId));

    /// <summary>IDs of stored files last written before <paramref name="limit"/>.</summary>
    public IReadOnlyList<Guid> FindStoredBefore(DateTimeOffset limit) =>
        [.. from file in new DirectoryInfo(documentsPath).EnumerateFiles("*" + PdfExtension)
            where file.LastWriteTimeUtc < limit.UtcDateTime
            let id = Guid.TryParseExact(Path.GetFileNameWithoutExtension(file.Name), "D", out var parsed) ? parsed : (Guid?)null
            where id is not null
            select id.Value];

    /// <summary>Deletes temporary files last written before <paramref name="limit"/> and returns how many there were.</summary>
    public int DeleteUploadsBefore(DateTimeOffset limit)
    {
        var abandoned = new DirectoryInfo(uploadsPath).EnumerateFiles("*" + UploadExtension)
            .Where(file => file.LastWriteTimeUtc < limit.UtcDateTime)
            .ToList();
        abandoned.ForEach(file => file.Delete());
        return abandoned.Count;
    }

    /// <summary>Throws when the storage directory cannot be written to.</summary>
    public void VerifyWritable()
    {
        var probe = Path.Combine(uploadsPath, Guid.NewGuid().ToString("N") + UploadExtension);
        using (new FileStream(probe, FileMode.CreateNew, FileAccess.Write, FileShare.None, bufferSize: 1, FileOptions.DeleteOnClose))
        {
        }
    }

    private static async Task<(long Size, string Sha256)> CopyAsync(Stream source, FileStream target, long maxBytes, CancellationToken cancellationToken)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var buffer = ArrayPool<byte>.Shared.Rent(BufferSize);
        try
        {
            long size = 0;
            int read;
            while ((read = await ReadUploadAsync(source, buffer, maxBytes, cancellationToken)) > 0)
            {
                size += read;
                if (size > maxBytes)
                {
                    throw new ApiException(FileTooLarge(maxBytes));
                }

                hash.AppendData(buffer, 0, read);
                await target.WriteAsync(buffer.AsMemory(0, read), cancellationToken);
            }

            return (size, Convert.ToHexStringLower(hash.GetHashAndReset()));
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(buffer);
        }
    }

    /// <summary>
    /// A connection that breaks off surfaces as an IOException, just like a disk error would. Only the
    /// first is the client's doing, so the two are told apart where the bytes are read.
    /// </summary>
    private static async ValueTask<int> ReadUploadAsync(Stream source, Memory<byte> buffer, long maxBytes, CancellationToken cancellationToken)
    {
        try
        {
            return await source.ReadAsync(buffer, cancellationToken);
        }
        catch (BadHttpRequestException exception) when (exception.StatusCode == StatusCodes.Status413PayloadTooLarge)
        {
            // The web server counts the whole request, and it reads ahead of the check in CopyAsync.
            throw new ApiException(FileTooLarge(maxBytes));
        }
        catch (IOException exception) when (exception is not BadHttpRequestException)
        {
            throw new ApiException(ApiProblem.BadRequest("validation_failed", "The upload ended before the file was complete."));
        }
    }

    public static ApiProblem FileTooLarge(long maxBytes) => ApiProblem.TooLarge(
        "file_too_large",
        string.Create(CultureInfo.InvariantCulture, $"This server accepts PDF files up to {maxBytes / (1024.0 * 1024.0):0.##} MiB."));

    private string PathOf(Guid documentId) => Path.Combine(documentsPath, documentId.ToString("D") + PdfExtension);

    private static FileStreamOptions CreatePrivateFile()
    {
        var options = new FileStreamOptions
        {
            Mode = FileMode.CreateNew,
            Access = FileAccess.Write,
            Share = FileShare.None,
            BufferSize = 0,
            Options = FileOptions.Asynchronous,
        };
        if (!OperatingSystem.IsWindows())
        {
            options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        }

        return options;
    }
}

/// <summary>A completely received file that is not part of any document yet. Disposing it deletes the file unless it was kept.</summary>
public sealed record TemporaryUpload(string Path, long SizeBytes, string Sha256) : IDisposable
{
    public void Dispose() => File.Delete(Path);
}
