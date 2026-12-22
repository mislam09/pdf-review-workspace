namespace PdfReviewWorkspace.Tests.Support;

/// <summary>The system clock, optionally moved forward. Timers keep running at normal speed.</summary>
public sealed class TestClock : TimeProvider
{
    private TimeSpan offset;

    public override DateTimeOffset GetUtcNow() => base.GetUtcNow() + offset;

    public void Advance(TimeSpan time) => offset += time;
}
