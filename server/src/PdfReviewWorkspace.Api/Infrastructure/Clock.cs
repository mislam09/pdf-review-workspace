namespace PdfReviewWorkspace.Api.Infrastructure;

public static class Clock
{
    /// <summary>
    /// Current time without the sub-millisecond part. The API exposes milliseconds, so storing
    /// more would make a timestamp read back from the database differ from the one just returned.
    /// </summary>
    public static DateTimeOffset GetUtcNowInMilliseconds(this TimeProvider clock) =>
        DateTimeOffset.FromUnixTimeMilliseconds(clock.GetUtcNow().ToUnixTimeMilliseconds());
}
