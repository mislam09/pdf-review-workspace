using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.Options;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Persistence;

namespace PdfReviewWorkspace.Api.Auth;

public static class AuthSetup
{
    public static IServiceCollection AddAccounts(this IServiceCollection services, HostingOptions hosting, StorageOptions storage)
    {
        services.AddIdentityCore<AppUser>()
            .AddEntityFrameworkStores<AppDbContext>()
            .AddSignInManager();
        services.AddOptions<IdentityOptions>().Configure<IOptions<AccountOptions>>((identity, accounts) =>
        {
            identity.Lockout.MaxFailedAccessAttempts = accounts.Value.MaxFailedSignIns;
            identity.Lockout.DefaultLockoutTimeSpan = accounts.Value.LockoutDuration;

            // CredentialRules decides what is acceptable. Length matters more than character
            // classes, so Identity's composition rules are switched off.
            identity.Password.RequiredLength = CredentialRules.MinPasswordLength;
            identity.Password.RequireDigit = false;
            identity.Password.RequireLowercase = false;
            identity.Password.RequireUppercase = false;
            identity.Password.RequireNonAlphanumeric = false;
        });
        // OWASP's current recommendation for PBKDF2 with HMAC-SHA-512.
        services.Configure<PasswordHasherOptions>(hasher => hasher.IterationCount = 210_000);

        services.AddAuthentication(IdentityConstants.ApplicationScheme)
            .AddCookie(IdentityConstants.ApplicationScheme, cookie =>
            {
                cookie.Cookie.Name = "prw_session";
                cookie.Cookie.HttpOnly = true;
                cookie.Cookie.SameSite = SameSiteMode.Strict;
                cookie.Cookie.SecurePolicy = hosting.CookieSecurePolicy;
                cookie.SlidingExpiration = true;
                cookie.Events = new CookieAuthenticationEvents
                {
                    OnValidatePrincipal = SecurityStampValidator.ValidatePrincipalAsync,
                    // The default is a redirect to a login page, which an API client cannot use.
                    OnRedirectToLogin = context => ApiProblem.NotAuthenticated.WriteAsync(context.HttpContext),
                    OnRedirectToAccessDenied = context => ApiProblem.NotPermitted.WriteAsync(context.HttpContext),
                };
            });
        services.AddOptions<CookieAuthenticationOptions>(IdentityConstants.ApplicationScheme)
            .Configure<IOptions<AccountOptions>>((cookie, accounts) => cookie.ExpireTimeSpan = accounts.Value.SessionLifetime);

        // Endpoints are closed unless they explicitly allow anonymous access.
        services.AddAuthorizationBuilder()
            .SetFallbackPolicy(new AuthorizationPolicyBuilder().RequireAuthenticatedUser().Build());

        // Session cookies are encrypted with these keys, so losing them would sign everyone out.
        services.AddDataProtection()
            .SetApplicationName("PdfReviewWorkspace")
            .PersistKeysToFileSystem(PrivateDirectory.Create(storage.KeysPath));

        services.AddScoped<AccountService>();
        return services;
    }
}
