using System.Net;
using Microsoft.AspNetCore.HttpOverrides;

namespace PdfReviewWorkspace.Api.Infrastructure;

/// <summary>How browsers reach this server. The defaults fit plain HTTP on the loopback interface.</summary>
public sealed class HostingOptions
{
    public const string Section = "Hosting";

    /// <summary>
    /// Set to true when browsers reach the server over HTTPS. Cookies are then marked Secure and
    /// HSTS is sent. Leave it false for http://localhost, where Secure cookies would not be stored.
    /// </summary>
    public bool Https { get; init; }

    /// <summary>
    /// Extra origins (for example "https://review.example.org") allowed to open live connections.
    /// The address the request itself was sent to is always allowed.
    /// </summary>
    public string[] AllowedOrigins { get; init; } = [];

    /// <summary>IP addresses of reverse proxies whose X-Forwarded-For and X-Forwarded-Proto headers are trusted.</summary>
    public string[] KnownProxies { get; init; } = [];

    /// <summary>Networks in CIDR notation (for example "172.20.0.0/16") that contain trusted reverse proxies.</summary>
    public string[] KnownNetworks { get; init; } = [];

    public CookieSecurePolicy CookieSecurePolicy => Https ? CookieSecurePolicy.Always : CookieSecurePolicy.SameAsRequest;

    public bool IsValid() =>
        AllowedOrigins.All(origin => Uri.TryCreate(origin, UriKind.Absolute, out var uri) && uri.GetLeftPart(UriPartial.Authority) == origin)
        && KnownProxies.All(proxy => IPAddress.TryParse(proxy, out _))
        && KnownNetworks.All(network => System.Net.IPNetwork.TryParse(network, out _));

    /// <summary>
    /// Builds the trusted-proxy settings, or returns null when no proxy is configured. Forwarded
    /// headers are ignored in that case, because any client could send them.
    /// </summary>
    public ForwardedHeadersOptions? CreateForwardedHeadersOptions()
    {
        if (KnownProxies.Length == 0 && KnownNetworks.Length == 0)
        {
            return null;
        }

        var options = new ForwardedHeadersOptions
        {
            ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto,
        };

        // The framework trusts loopback by default. Only what the operator listed should count.
        options.KnownProxies.Clear();
        options.KnownIPNetworks.Clear();
        foreach (var proxy in KnownProxies)
        {
            options.KnownProxies.Add(IPAddress.Parse(proxy));
        }

        foreach (var network in KnownNetworks)
        {
            options.KnownIPNetworks.Add(System.Net.IPNetwork.Parse(network));
        }

        return options;
    }
}
