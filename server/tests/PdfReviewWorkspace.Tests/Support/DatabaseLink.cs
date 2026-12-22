using System.Net;
using System.Net.Sockets;
using Npgsql;

namespace PdfReviewWorkspace.Tests.Support;

/// <summary>
/// The network between the application and PostgreSQL. It can break at the worst moment: the
/// application has asked for a commit and loses its connection before the answer, while the
/// database still receives the request and carries it out a little later.
/// </summary>
public sealed class DatabaseLink : IAsyncDisposable
{
    private static readonly TimeSpan CommitDelay = TimeSpan.FromMilliseconds(700);

    /// <summary>With its terminator, because every transaction also starts with the words READ COMMITTED.</summary>
    private static ReadOnlySpan<byte> CommitStatement => "COMMIT\0"u8;

    private readonly TcpListener listener = new(IPAddress.Loopback, 0);
    private readonly CancellationTokenSource stopping = new();
    private readonly NpgsqlConnectionStringBuilder database;
    private readonly Task accepting;
    private int commitsToLose;

    public DatabaseLink(string connectionString)
    {
        database = new NpgsqlConnectionStringBuilder(connectionString);
        listener.Start();
        accepting = AcceptAsync();
    }

    /// <summary>Leads to the same database, through this link.</summary>
    public string ConnectionString => new NpgsqlConnectionStringBuilder(database.ConnectionString)
    {
        Host = IPAddress.Loopback.ToString(),
        Port = ((IPEndPoint)listener.LocalEndpoint).Port,
    }.ConnectionString;

    public void LoseTheAnswerToTheNextCommit() => Interlocked.Exchange(ref commitsToLose, 1);

    public async ValueTask DisposeAsync()
    {
        await stopping.CancelAsync();
        await accepting;
        listener.Dispose();
        stopping.Dispose();
    }

    private async Task AcceptAsync()
    {
        var connections = new List<Task>();
        try
        {
            while (true)
            {
                connections.Add(ForwardAsync(await listener.AcceptTcpClientAsync(stopping.Token)));
            }
        }
        catch (OperationCanceledException)
        {
            await Task.WhenAll(connections);
        }
    }

    private async Task ForwardAsync(TcpClient application)
    {
        using var server = new TcpClient();
        using (application)
        {
            try
            {
                await server.ConnectAsync(database.Host!, database.Port, stopping.Token);
                var answers = server.GetStream().CopyToAsync(application.GetStream(), stopping.Token);
                await ForwardRequestsAsync(application, server.GetStream());
                server.Close();
                await answers;
            }
            catch (Exception exception) when (exception is IOException or ObjectDisposedException or OperationCanceledException)
            {
                // Every connection ends with one side hanging up, which the other direction sees as an error.
            }
        }
    }

    private async Task ForwardRequestsAsync(TcpClient application, NetworkStream server)
    {
        var buffer = new byte[64 * 1024];
        int length;
        while ((length = await application.GetStream().ReadAsync(buffer, stopping.Token)) > 0)
        {
            if (buffer.AsSpan(0, length).IndexOf(CommitStatement) >= 0 && Interlocked.Exchange(ref commitsToLose, 0) == 1)
            {
                application.Close();
                await Task.Delay(CommitDelay, stopping.Token);
                await server.WriteAsync(buffer.AsMemory(0, length), stopping.Token);
                // PostgreSQL finishes a commit it has received even when nobody waits for the answer.
                await Task.Delay(CommitDelay, stopping.Token);
                return;
            }

            await server.WriteAsync(buffer.AsMemory(0, length), stopping.Token);
        }
    }
}
