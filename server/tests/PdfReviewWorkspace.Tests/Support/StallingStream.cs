namespace PdfReviewWorkspace.Tests.Support;

/// <summary>Delivers its bytes and then never ends, like an upload over a connection that went silent.</summary>
public sealed class StallingStream(byte[] start) : ReadOnlyStream
{
    private bool delivered;

    public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
    {
        if (delivered || start.Length == 0)
        {
            await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
        }

        delivered = true;
        start.CopyTo(buffer);
        return start.Length;
    }
}
