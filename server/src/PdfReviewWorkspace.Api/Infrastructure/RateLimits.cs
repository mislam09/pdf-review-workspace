using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Threading.RateLimiting;
using Microsoft.Extensions.Options;
using PdfReviewWorkspace.Api.Auth;

namespace PdfReviewWorkspace.Api.Infrastructure;

/// <summary>Fixed-window request limits for the operations that cost the most or invite guessing.</summary>
public sealed class RateLimitOptions
{
    public const string Section = "RateLimits";

    /// <summary>Registration and sign-in attempts per client address.</summary>
    public RequestLimit Auth { get; init; } = new() { Requests = 20, WindowSeconds = 60 };

    /// <summary>PDF uploads per account.</summary>
    public RequestLimit Uploads { get; init; } = new() { Requests = 30, WindowSeconds = 600 };

    /// <summary>Operation batches per account.</summary>
    public RequestLimit Operations { get; init; } = new() { Requests = 300, WindowSeconds = 60 };

    /// <summary>Creating, previewing and accepting invitations, per account.</summary>
    public RequestLimit Invitations { get; init; } = new() { Requests = 60, WindowSeconds = 600 };

    public bool IsValid() =>
        new[] { Auth, Uploads, Operations, Invitations }.All(limit => limit is { Requests: > 0, WindowSeconds: > 0 });
}

public sealed class RequestLimit
{
    public int Requests { get; init; }

    public int WindowSeconds { get; init; }
}

public static class RateLimits
{
    public const string Auth = "auth";
    public const string Uploads = "uploads";
    public const string Operations = "operations";
    public const string Invitations = "invitations";

    public static IServiceCollection AddRateLimits(this IServiceCollection services) =>
        services.AddRateLimiter(limiter =>
        {
            limiter.AddPolicy(Auth, context => Window(context, options => options.Auth, ClientAddress(context)));
            limiter.AddPolicy(Uploads, context => Window(context, options => options.Uploads, Account(context)));
            limiter.AddPolicy(Operations, context => Window(context, options => options.Operations, Account(context)));
            limiter.AddPolicy(Invitations, context => Window(context, options => options.Invitations, Account(context)));
            limiter.OnRejected = async (rejected, _) =>
            {
                if (rejected.Lease.TryGetMetadata(MetadataName.RetryAfter, out var retryAfter))
                {
                    var seconds = Math.Max(1, (int)Math.Ceiling(retryAfter.TotalSeconds));
                    rejected.HttpContext.Response.Headers.RetryAfter = seconds.ToString(CultureInfo.InvariantCulture);
                }

                await ApiProblem.RateLimited.WriteAsync(rejected.HttpContext);
            };
        });

    private static RateLimitPartition<string> Window(HttpContext context, Func<RateLimitOptions, RequestLimit> select, string partitionKey)
    {
        var limit = select(context.RequestServices.GetRequiredService<IOptions<RateLimitOptions>>().Value);
        return RateLimitPartition.GetFixedWindowLimiter(partitionKey, _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = limit.Requests,
            Window = TimeSpan.FromSeconds(limit.WindowSeconds),
            QueueLimit = 0,
        });
    }

    private static string Account(HttpContext context) =>
        context.User.FindUserId()?.ToString() ?? ClientAddress(context);

    private static string ClientAddress(HttpContext context)
    {
        var address = context.Connection.RemoteIpAddress;
        if (address is null)
        {
            return "unknown";
        }

        if (address.IsIPv4MappedToIPv6)
        {
            address = address.MapToIPv4();
        }

        // One IPv6 customer usually controls a whole /64, so count that prefix as one client.
        return address.AddressFamily == AddressFamily.InterNetworkV6
            ? new IPAddress([.. address.GetAddressBytes().Take(8), .. new byte[8]]).ToString()
            : address.ToString();
    }
}
