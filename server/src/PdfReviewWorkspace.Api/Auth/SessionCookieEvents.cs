using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Identity;
using PdfReviewWorkspace.Api.Infrastructure;

namespace PdfReviewWorkspace.Api.Auth;

/// <summary>Ties the session cookie to an entry in <see cref="UserSessions"/>.</summary>
public sealed class SessionCookieEvents(UserSessions sessions) : CookieAuthenticationEvents
{
    /// <summary>
    /// Every sign-in gets an entry of its own. One that the browser still has is ended and never
    /// taken over: a copy of the old cookie would otherwise become a session of the new account.
    /// </summary>
    public override async Task SigningIn(CookieSigningInContext context)
    {
        await sessions.EndAsync(context.HttpContext.User);
        var id = await sessions.StartAsync(context.Principal!.GetUserId(), context.HttpContext.RequestAborted);
        context.Principal!.SetSessionId(id);
    }

    public override async Task ValidatePrincipal(CookieValidatePrincipalContext context)
    {
        if (await sessions.ContinueAsync(context.Principal!, context.HttpContext.RequestAborted))
        {
            await SecurityStampValidator.ValidatePrincipalAsync(context);
        }
        else
        {
            // The cookie is not deleted, because by now the browser may have a newer one from another tab.
            context.RejectPrincipal();
        }
    }

    public override Task SigningOut(CookieSigningOutContext context) => sessions.EndAsync(context.HttpContext.User);

    // The defaults are redirects to a login page, which an API client cannot use.
    public override Task RedirectToLogin(RedirectContext<CookieAuthenticationOptions> context) =>
        ApiProblem.NotAuthenticated.WriteAsync(context.HttpContext);

    public override Task RedirectToAccessDenied(RedirectContext<CookieAuthenticationOptions> context) =>
        ApiProblem.NotPermitted.WriteAsync(context.HttpContext);

    /// <summary>Identity rebuilds the principal from time to time and only knows its own claims.</summary>
    public static Task KeepSessionAsync(SecurityStampRefreshingPrincipalContext context)
    {
        if (context.CurrentPrincipal?.FindSessionId() is { } id)
        {
            context.NewPrincipal?.SetSessionId(id);
        }

        return Task.CompletedTask;
    }
}
