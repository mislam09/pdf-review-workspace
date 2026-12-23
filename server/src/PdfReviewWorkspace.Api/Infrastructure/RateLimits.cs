using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.Options;
using PdfReviewWorkspace.Api.Auth;

namespace PdfReviewWorkspace.Api.Infrastructure;

/// <summary>Limits for the requests that cost the most or invite guessing. All but one count requests in a fixed window.</summary>
public sealed class RateLimitOptions
{
    public const string Section = "RateLimits";

    /// <summary>Registration and sign-in attempts per client address.</summary>
    public RequestLimit Auth { get; init; } = new() { Requests = 20, WindowSeconds = 60 };

    /// <summary>PDF uploads per account.</summary>
    public RequestLimit Uploads { get; init; } = new() { Requests = 30, WindowSeconds = 600 };

    /// <summary>
    /// PDF uploads per account that may be in progress at the same time. The window alone would let
    /// slow uploads pile up, each with an open connection and a temporary file.
    /// </summary>
    public int ConcurrentUploads { get; init; } = 3;

    /// <summary>Operation batches per account.</summary>
    public RequestLimit Operations { get; init; } = new() { Requests = 300, WindowSeconds = 60 };

    /// <summary>
    /// Snapshots, pages of changes and PDF downloads per account. An application that polls and
    /// catches up in several tabs stays far below it.
    /// </summary>
    public RequestLimit Reads { get; init; } = new() { Requests = 600, WindowSeconds = 60 };

    /// <summary>Creating, previewing and accepting invitations, per account.</summary>
    public RequestLimit Invitations { get; init; } = new() { Requests = 60, WindowSeconds = 600 };

    public bool IsValid() =>
        ConcurrentUploads > 0 && new[] { Auth, Uploads, Operations, Reads, Invitations }.All(limit => limit is { Requests: > 0, WindowSeconds: > 0 });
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
    public const string Reads = "reads";
    public const string Invitations = "invitations";

    /// <summary>What to answer in Retry-After when a running upload has to finish first and nobody knows when it will.</summary>
    public const string BusyRetrySeconds = "10";

    public static IServiceCollection AddRateLimits(this IServiceCollection services) =>
        services.AddRateLimiter(limiter =>
        {
            limiter.AddPolicy(Auth, context => Window(context, options => options.Auth, ClientAddress(context)));
            limiter.AddPolicy(Uploads, context => Window(context, options => options.Uploads, Account(context)));
            limiter.AddPolicy(Operations, context => Window(context, options => options.Operations, Account(context)));
            limiter.AddPolicy(Reads, context => Window(context, options => options.Reads, Account(context)));
            limiter.AddPolicy(Invitations, context => Window(context, options => options.Invitations, Account(context)));

            // An endpoint can name only one policy, so the second limit on uploads is a global one that lets everything else pass.
            limiter.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(context =>
                context.GetEndpoint()?.Metadata.GetMetadata<EnableRateLimitingAttribute>()?.PolicyName == Uploads
                    ? RateLimitPartition.GetConcurrencyLimiter(Account(context), _ => new ConcurrencyLimiterOptions
                    {
                        PermitLimit = Options(context).ConcurrentUploads,
                        QueueLimit = 0,
                    })
                    : RateLimitPartition.GetNoLimiter(""));
            limiter.OnRejected = async (rejected, _) =>
            {
                rejected.HttpContext.Response.Headers.RetryAfter = rejected.Lease.TryGetMetadata(MetadataName.RetryAfter, out var retryAfter)
                    ? Math.Max(1, (int)Math.Ceiling(retryAfter.TotalSeconds)).ToString(CultureInfo.InvariantCulture)
                    : BusyRetrySeconds;
                await ApiProblem.RateLimited.WriteAsync(rejected.HttpContext);
            };
        });

    private static RateLimitPartition<string> Window(HttpContext context, Func<RateLimitOptions, RequestLimit> select, string partitionKey)
    {
        var limit = select(Options(context));
        return RateLimitPartition.GetFixedWindowLimiter(partitionKey, _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = limit.Requests,
            Window = TimeSpan.FromSeconds(limit.WindowSeconds),
            QueueLimit = 0,
        });
    }

    private static RateLimitOptions Options(HttpContext context) =>
        context.RequestServices.GetRequiredService<IOptions<RateLimitOptions>>().Value;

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
