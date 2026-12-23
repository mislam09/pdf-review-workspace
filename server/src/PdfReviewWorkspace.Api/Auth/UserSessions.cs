using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Live;
using PdfReviewWorkspace.Api.Persistence;

namespace PdfReviewWorkspace.Api.Auth;

/// <summary>
/// The list of signed-in browsers. A session cookie names one entry and is worthless without it,
/// so signing out ends every copy of the cookie and not only the one in that browser.
/// </summary>
public sealed class UserSessions(AppDbContext db, LiveNotifier live, TimeProvider clock, IOptions<AccountOptions> options)
{
    public static readonly TimeSpan UsePrecision = TimeSpan.FromDays(1);

    public async Task<Guid> StartAsync(Guid userId, CancellationToken cancellationToken)
    {
        var now = clock.GetUtcNowInMilliseconds();
        // The cookies of these entries have expired. Whoever closes the browser for good never signs out.
        var abandoned = now - options.Value.SessionLifetime - UsePrecision;
        await db.UserSessions.Where(session => session.LastUsedAt < abandoned).ExecuteDeleteAsync(cancellationToken);

        var session = new UserSession { Id = Guid.NewGuid(), UserId = userId, LastUsedAt = now };
        db.UserSessions.Add(session);
        await db.SaveChangesAsync(cancellationToken);
        return session.Id;
    }

    /// <summary>Returns whether the session still exists, and notes that it is in use.</summary>
    public async Task<bool> ContinueAsync(ClaimsPrincipal principal, CancellationToken cancellationToken)
    {
        if (principal.FindSessionId() is not { } id)
        {
            return false;
        }

        var sessions = db.UserSessions.Where(session => session.Id == id);
        var lastUsedAt = await sessions.Select(session => (DateTimeOffset?)session.LastUsedAt).SingleOrDefaultAsync(cancellationToken);
        var now = clock.GetUtcNowInMilliseconds();
        if (lastUsedAt is null || now - lastUsedAt < UsePrecision)
        {
            return lastUsedAt is not null;
        }

        return await sessions.ExecuteUpdateAsync(update => update.SetProperty(session => session.LastUsedAt, now), cancellationToken) > 0;
    }

    /// <summary>Ends the session a request came with, if any, and closes the account's live connections.</summary>
    public async Task EndAsync(ClaimsPrincipal principal)
    {
        if (principal.FindSessionId() is not { } id)
        {
            return;
        }

        // Not tied to the request: a browser that closes right after signing out still means it.
        await db.UserSessions.Where(session => session.Id == id).ExecuteDeleteAsync(CancellationToken.None);
        // The account's other browsers connect again on their own.
        live.Disconnect(principal.GetUserId());
    }
}
