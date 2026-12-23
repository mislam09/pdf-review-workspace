using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using PdfReviewWorkspace.Api.Infrastructure;

namespace PdfReviewWorkspace.Api.Auth;

/// <summary>Creates accounts and checks passwords.</summary>
public sealed partial class AccountService(
    UserManager<AppUser> users,
    SignInManager<AppUser> signIn,
    IPasswordHasher<AppUser> hasher,
    TimeProvider clock,
    ILogger<AccountService> logger)
{
    private static readonly AppUser NoUser = new() { DisplayName = "" };

    /// <summary>A hash of a random password, made once, that <see cref="SpendVerificationTime"/> compares against.</summary>
    private static string? decoyHash;

    public async Task<AppUser> RegisterAsync(RegisterRequest request)
    {
        var displayName = PlainText.WithoutDirectionControls(request.DisplayName).Trim();
        var errors = CredentialRules.Validate(request.Username, displayName, request.Password);
        if (errors.Count > 0)
        {
            throw new ApiException(ApiProblem.Validation(errors));
        }

        var user = new AppUser
        {
            Id = Guid.CreateVersion7(),
            UserName = request.Username,
            DisplayName = displayName,
            CreatedAt = clock.GetUtcNowInMilliseconds(),
        };
        if (!await TryCreateAsync(user, request.Password))
        {
            throw new ApiException(ApiProblem.Conflict("username_taken", "This username is already in use on this server."));
        }

        await signIn.SignInAsync(user, isPersistent: true);
        LogRegistered(user.Id);
        return user;
    }

    /// <summary>
    /// Signs in, or returns null. Unknown username, wrong password and locked account all give the
    /// same answer after the same amount of hashing, so neither reveals which accounts exist.
    /// </summary>
    public async Task<AppUser?> SignInAsync(LoginRequest request)
    {
        if (request.Password.Length > CredentialRules.MaxPasswordLength)
        {
            return null;
        }

        // A name that no account can have is not looked up. It may contain characters PostgreSQL rejects.
        var user = CredentialRules.IsUsername(request.Username) ? await users.FindByNameAsync(request.Username) : null;
        if (user is null || await users.IsLockedOutAsync(user))
        {
            SpendVerificationTime(request.Password);
            return null;
        }

        var result = await signIn.PasswordSignInAsync(user, request.Password, isPersistent: true, lockoutOnFailure: true);
        if (result.IsLockedOut)
        {
            LogLockedOut(user.Id);
        }

        return result.Succeeded ? user : null;
    }

    private async Task<bool> TryCreateAsync(AppUser user, string password)
    {
        try
        {
            var result = await users.CreateAsync(user, password);
            if (result.Succeeded)
            {
                return true;
            }

            if (result.Errors.Any(error => error.Code == nameof(IdentityErrorDescriber.DuplicateUserName)))
            {
                return false;
            }

            throw new InvalidOperationException($"Identity rejected an account that passed validation: {string.Join(", ", result.Errors.Select(error => error.Code))}");
        }
        catch (DbUpdateException exception) when (exception.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
        {
            // Two registrations for the same name passed Identity's check together; the unique index let one through.
            return false;
        }
    }

    private void SpendVerificationTime(string password)
    {
        decoyHash ??= hasher.HashPassword(NoUser, Guid.NewGuid().ToString());
        hasher.VerifyHashedPassword(NoUser, decoyHash, password);
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "Account {UserId} registered")]
    private partial void LogRegistered(Guid userId);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Account {UserId} is locked after repeated failed sign-ins")]
    private partial void LogLockedOut(Guid userId);
}
