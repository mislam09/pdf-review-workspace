using System.ComponentModel.DataAnnotations;

namespace PdfReviewWorkspace.Api.Auth;

/// <summary>Sign-in behavior.</summary>
public sealed class AccountOptions
{
    public const string Section = "Accounts";

    /// <summary>How long a session lasts without activity. Using the application extends it.</summary>
    [Range(typeof(TimeSpan), "00:00:02", "365.00:00:00")]
    public TimeSpan SessionLifetime { get; init; } = TimeSpan.FromDays(14);

    /// <summary>Wrong passwords in a row before an account is locked for <see cref="LockoutDuration"/>.</summary>
    [Range(3, 100)]
    public int MaxFailedSignIns { get; init; } = 10;

    [Range(typeof(TimeSpan), "00:00:01", "1.00:00:00")]
    public TimeSpan LockoutDuration { get; init; } = TimeSpan.FromMinutes(5);
}
