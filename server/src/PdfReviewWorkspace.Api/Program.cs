using Microsoft.AspNetCore.HttpLogging;
using Microsoft.Extensions.Options;
using PdfReviewWorkspace.Api.Auth;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Documents.Inspection;
using PdfReviewWorkspace.Api.Documents.Publishing;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Live;
using PdfReviewWorkspace.Api.Persistence;
using PdfReviewWorkspace.Api.Review;
using PdfReviewWorkspace.Api.Sharing;

if (args is [PdfInspectionCommand.Name, ..])
{
    return PdfInspectionCommand.Run(args);
}

var builder = WebApplication.CreateBuilder(args);
builder.WebHost.ConfigureKestrel(kestrel =>
{
    kestrel.AddServerHeader = false;
    // Enough for every small JSON body. Endpoints that take more declare their own limit.
    kestrel.Limits.MaxRequestBodySize = 64 * 1024;
});

var services = builder.Services;
var configuration = builder.Configuration;
if (configuration["Secrets:Directory"] is { Length: > 0 } secrets)
{
    // One file per setting, named like the environment variable. Unlike variables, files do not
    // show up in "docker inspect" and are not inherited by child processes.
    configuration.AddKeyPerFile(secrets, optional: false);
}

// Two sections are needed while services are being registered. All of them are validated on start.
var hosting = configuration.GetSection(HostingOptions.Section).Get<HostingOptions>() ?? new HostingOptions();
var storage = (configuration.GetSection(StorageOptions.Section).Get<StorageOptions>() ?? new StorageOptions()).ResolvePaths(builder.Environment.ContentRootPath);

services.AddOptions<HostingOptions>().BindConfiguration(HostingOptions.Section)
    .Validate(options => options.IsValid(), "Hosting: origins must look like https://host[:port], proxies must be IP addresses and networks must be in CIDR notation.")
    .ValidateOnStart();
services.AddOptions<StorageOptions>().BindConfiguration(StorageOptions.Section)
    .PostConfigure(options => options.ResolvePaths(builder.Environment.ContentRootPath))
    .ValidateDataAnnotations().ValidateOnStart();
services.AddOptions<DatabaseOptions>().BindConfiguration(DatabaseOptions.Section).ValidateOnStart();
services.AddOptions<AccountOptions>().BindConfiguration(AccountOptions.Section).ValidateDataAnnotations().ValidateOnStart();
services.AddOptions<LimitsOptions>().BindConfiguration(LimitsOptions.Section).ValidateDataAnnotations().ValidateOnStart();
services.AddOptions<PdfInspectionOptions>().BindConfiguration(PdfInspectionOptions.Section).ValidateDataAnnotations().ValidateOnStart();
services.AddOptions<RateLimitOptions>().BindConfiguration(RateLimitOptions.Section)
    .Validate(options => options.IsValid(), "RateLimits: ConcurrentUploads and the Requests and WindowSeconds of every limit must be positive numbers.")
    .ValidateOnStart();

services.AddSingleton(TimeProvider.System);
services.AddDatabase(configuration);
services.AddAccounts(hosting, storage);
services.AddAntiforgeryHeader(hosting);
services.AddRateLimits();
services.AddServerHealthChecks();
services.AddExceptionHandler<ProblemExceptionHandler>();
services.AddProblemDetails();
services.ConfigureHttpJsonOptions(json => ApiJson.Configure(json.SerializerOptions));
services.Configure<RouteHandlerOptions>(routes => routes.ThrowOnBadRequest = true);
services.AddHttpLogging(logging =>
{
    // Paths contain document IDs at most. Headers, query strings and bodies are never logged,
    // because they carry cookies, tokens and people's comments.
    logging.LoggingFields = HttpLoggingFields.RequestMethod | HttpLoggingFields.RequestPath | HttpLoggingFields.ResponseStatusCode | HttpLoggingFields.Duration;
    logging.CombineLogs = true;
});
services.AddSignalR(signalR => signalR.MaximumReceiveMessageSize = 4 * 1024);

services.AddSingleton<DocumentStorage>();
services.AddSingleton<PdfInspectionRunner>();
services.AddSingleton<OrphanFileCleaner>();
services.AddHostedService(provider => provider.GetRequiredService<OrphanFileCleaner>());
services.AddSingleton<LiveConnections>();
services.AddSingleton<LiveNotifier>();
services.AddScoped<DocumentAccess>();
services.AddScoped<DocumentQueries>();
services.AddScoped<DocumentService>();
services.AddScoped<DocumentPublisher>();
services.AddScoped<ReviewQueries>();
services.AddScoped<OperationProcessor>();
services.AddScoped<InvitationService>();
services.AddScoped<MemberService>();

var app = builder.Build();

if (hosting.CreateForwardedHeadersOptions() is { } forwardedHeaders)
{
    app.UseForwardedHeaders(forwardedHeaders);
}

app.UseSecurityHeaders();
if (hosting.Https)
{
    app.UseHsts();
}

app.UseStaticSite();
// Outside the exception handler, so that the log shows the status code the client got.
app.UseHttpLogging();
app.UseExceptionHandler();
app.UseStatusCodePages(error => ApiProblem.ForStatus(error.HttpContext.Response.StatusCode).WriteAsync(error.HttpContext));
app.UseRouting();
app.UseUnmatchedRequests();
app.UseHubOriginCheck();
app.UseAuthentication();
app.UseRateLimiter();
app.UseAuthorization();
app.UseAntiforgeryHeader();

// Anonymous access has to be granted explicitly, see the fallback policy in AuthSetup.
var api = app.MapGroup("/api");
api.MapAuth();
api.MapDocuments();
api.MapReview();
api.MapSharing();
app.MapHub<ReviewHub>("/hubs/review", hub => hub.CloseOnAuthenticationExpiration = true);
app.MapServerHealthChecks();

if (app.Services.GetRequiredService<IOptions<DatabaseOptions>>().Value.MigrateOnStartup)
{
    await DatabaseMigrator.MigrateAsync(app.Services);
}

await app.RunAsync();
return 0;
