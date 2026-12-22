using PdfReviewWorkspace.Api.Infrastructure;

namespace PdfReviewWorkspace.Api.Auth;

public sealed record RegisterRequest(string Username, string DisplayName, string Password);

public sealed record LoginRequest(string Username, string Password);

public sealed record AntiforgeryResponse(string Token, string HeaderName);

public sealed record UserDto(Guid Id, string Username, string DisplayName)
{
    public static UserDto From(AppUser user) => new(user.Id, user.UserName!, user.DisplayName);
}

public sealed record LimitsDto(
    long MaxFileBytes,
    int MaxPages,
    int MaxEntitiesPerDocument,
    int MaxOperationsPerBatch,
    long StorageBytesPerUser,
    int DocumentsPerUser)
{
    public static LimitsDto From(LimitsOptions limits) => new(
        limits.MaxFileBytes,
        limits.MaxPages,
        limits.MaxEntitiesPerDocument,
        limits.MaxOperationsPerBatch,
        limits.StorageBytesPerUser,
        limits.DocumentsPerUser);
}

public sealed record SessionResponse(bool Authenticated, UserDto? User, LimitsDto Limits)
{
    public static SessionResponse For(AppUser? user, LimitsOptions limits) =>
        new(user is not null, user is null ? null : UserDto.From(user), LimitsDto.From(limits));
}
