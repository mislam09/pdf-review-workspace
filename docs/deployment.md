# Running your own server

This page is for people who can use Docker but do not know this project. The server adds accounts,
sharing and synchronization to the PDF reader. It consists of two containers: the application and
a PostgreSQL database.

You need Docker with a current version of Docker Compose, and about 4 GB of free disk space for the
first build. The two containers use about 150 MB of memory when idle. Checking an uploaded PDF can
take up to 512 MB more, and two are checked at the same time.

The commands on this page were run on macOS (Apple silicon) with Colima, Docker Engine 29.5 and
Compose 5.8. The backup scripts were also run on Ubuntu with Compose 5.1 and on Alpine Linux. The
end-to-end tests also build and start the application on Ubuntu 24.04 (x64) with Docker Engine 28.0
and Compose 2.38. Older versions were not tried. Windows was not tested; the scripts need a Linux
shell there, such as WSL.

## Start it on one computer

Get the project with Git:

```bash
git clone https://github.com/mislam09/pdf-review-workspace.git
cd pdf-review-workspace
```

Or download the source code of the
[latest release](https://github.com/mislam09/pdf-review-workspace/releases/latest), unpack it and open
a terminal in its folder. Then start the application:

```bash
docker compose up --detach --build --wait
```

The first start downloads the build tools and builds the application, which can take several
minutes. The command returns when the server is ready. Then open <http://localhost:8090> and create
an account.

Nothing has to be configured. The first start generates a random database password and creates the
tables. The server can only be reached from the computer it runs on; the section about
[HTTPS](#put-it-on-the-internet-with-https) explains how to change that.

If port 8090 is in use, choose another one before the start:

```bash
echo 'APP_PORT=8100' >> .env
```

To see whether it is running, to stop it and to start it again:

```bash
docker compose ps
docker compose stop
docker compose start
```

It also starts again together with Docker, unless you stopped it.

## Where the data is

Everything is in Docker volumes. The names start with the name of the Compose project.

| Volume | Contents |
| --- | --- |
| `pdf-review-workspace_db-data` | Accounts, documents, marks, comments, history |
| `pdf-review-workspace_app-data` | Uploaded PDFs, and the keys that protect sign-in cookies |
| `pdf-review-workspace_secrets` | The generated database password |
| `pdf-review-workspace_caddy-data` | Certificates, only with the HTTPS setup |

Removing or rebuilding containers does not affect them. PDFs that people opened without sharing
them are not on the server at all, but in the browser that opened them.

## Change settings

Create a file `compose.override.yaml` next to `compose.yaml`. Docker Compose reads it by itself,
and Git ignores it. This example gives every account 1 GiB and 100 documents:

```yaml
services:
  app:
    environment:
      Limits__StorageBytesPerUser: "1073741824"
      Limits__DocumentsPerUser: "100"
```

Then apply it:

```bash
docker compose up --detach --wait
```

The server checks its settings when it starts. If a value is invalid, this command reports that the
`app` container is unhealthy, and `docker compose logs app` names the setting.

### Limits and quotas

| Setting | Default | Meaning |
| --- | --- | --- |
| `Limits__MaxFileBytes` | `26214400` (25 MiB) | Largest PDF that can be shared. The reader in the browser does not open larger files, so a higher value has no effect. |
| `Limits__MaxPages` | `250` | Most pages of a shared PDF. Here too, the reader does not open longer ones. |
| `Limits__StorageBytesPerUser` | `262144000` (250 MiB) | Total size of the PDFs one account owns |
| `Limits__DocumentsPerUser` | `20` | Documents one account owns. Documents shared by others do not count. |
| `Limits__MaxEntitiesPerDocument` | `10000` | Marks and replies in one document |
| `Limits__MaxOperationsPerBatch` | `100` | Edits in one request. The browser sends at most 100. |

### Requests per client

Whoever exceeds a limit gets an answer that says when to try again, and the application does so by
itself for synchronization. The counters are kept in memory and start again with the server.

| Setting | Default | Counted per |
| --- | --- | --- |
| `RateLimits__Auth__Requests` in `RateLimits__Auth__WindowSeconds` | `20` in `60` | Address: sign-ins and registrations |
| `RateLimits__Uploads__Requests` in `RateLimits__Uploads__WindowSeconds` | `30` in `600` | Account |
| `RateLimits__ConcurrentUploads` | `3` | Account, at the same time |
| `RateLimits__Operations__Requests` in `RateLimits__Operations__WindowSeconds` | `300` in `60` | Account: requests with edits |
| `RateLimits__Reads__Requests` in `RateLimits__Reads__WindowSeconds` | `600` in `60` | Account: requests for marks, changes and PDFs |
| `RateLimits__Invitations__Requests` in `RateLimits__Invitations__WindowSeconds` | `60` in `600` | Account |

### Accounts, files and hosting

| Setting | Default | Meaning |
| --- | --- | --- |
| `Accounts__SessionLifetime` | `14.00:00:00` (14 days) | How long a sign-in lasts without use |
| `Accounts__MaxFailedSignIns` | `10` | Wrong passwords in a row before an account is locked |
| `Accounts__LockoutDuration` | `00:05:00` | How long it stays locked |
| `PdfInspection__MaxConcurrent` | `2` | Uploaded PDFs that are checked at the same time |
| `PdfInspection__TimeLimit` | `00:00:20` | Longest time for checking one PDF |
| `PdfInspection__MemoryLimitMegabytes` | `512` | Most memory for checking one PDF |
| `Storage__CleanupInterval` | `01:00:00` | How often leftovers of failed uploads are removed |
| `Storage__OrphanMinimumAge` | `06:00:00` | How old leftovers must be. At least one hour. |
| `Logging__LogLevel__Microsoft.AspNetCore.HttpLogging` | `Information` | `Warning` leaves out the line for every request |
| `AllowedHosts` | `localhost;127.0.0.1;[::1]` | Host names the server answers to |
| `Hosting__Https` | `false` | Secure cookies and HSTS. The HTTPS setup below switches it on. |
| `Hosting__KnownNetworks__0`, `Hosting__KnownProxies__0` | none | Reverse proxies whose `X-Forwarded-For` and `X-Forwarded-Proto` headers are believed |
| `Hosting__AllowedOrigins__0` | none | Further addresses whose pages may open live connections. Rarely needed. |

`Storage__RootPath`, `Storage__KeysPath`, `Secrets__Directory` and the database connection are
set by the image and `compose.yaml`. Leave them as they are, or backups will miss data.

## Update

[Make a backup](#back-up) first, in the folder you have used so far. If you got the project with Git, go
on in the same folder:

```bash
git pull
docker compose up --detach --build --wait
```

If you downloaded it as an archive, unpack the source code of the
[latest release](https://github.com/mislam09/pdf-review-workspace/releases/latest) into a new folder.
Copy `.env` and `compose.override.yaml` from the old folder if you created them; the name of the
first one starts with a dot, so file managers may hide it. Then run this in the new folder:

```bash
docker compose up --detach --build --wait
```

This replaces the running version. Accounts and documents are kept, because Docker stores them outside
the folder. From now on, use the new folder. Keep the old one for its `backups/` and in case you want
to go back.

To go back, get the old version first: with Git, for example with `git checkout v1.0.0`; otherwise go to
the old folder. What comes next depends on the database. Changes to it are applied when a new version
starts, and the release notes say whether there are any.

- **Database unchanged:** run `docker compose up --detach --build --wait` as before. All data stays.
- **Database changed:** the old version cannot use the new database, so the backup is the only way back.
  Everything that was added since is deleted. Use the name of your own archive:

  ```bash
  docker compose build
  scripts/restore.sh --replace backups/pdf-review-workspace-20261222T221213Z.tar
  ```

With Git, run `git checkout main` before you update again.

PostgreSQL and the base images get security updates independently of this project. To include them,
run these two commands before `docker compose up`:

```bash
docker compose pull --ignore-buildable
docker compose build --pull
```

## Back up

```bash
scripts/backup.sh
```

This writes one archive to `backups/`, for example `backups/pdf-review-workspace-20261222T221213Z.tar`.
Give another directory as an argument if you like. While it works, the script needs space for twice
the size of the archive there. The archive contains the database, the uploaded PDFs and the session
keys, with checksums. It does not contain the database password, `.env` or `compose.override.yaml`;
copy the last two yourself if you use them.

The server is stopped while the data is copied and then started again, also after an error or
Ctrl+C. The database has to be running. People can keep working in the meantime; their browsers send
the edits afterwards. The script also compares every PDF with the checksum in the database and
reports damaged or missing ones.

Only your own account on the computer can read the archive. Keep it private and store a copy on
another computer. Whoever has it can read all shared documents and, with the session keys, act as
any of the accounts. The script asks no questions, so it can be run by a scheduler. It does not
delete old archives.

## Restore

On a new computer, [get the project](#start-it-on-one-computer), but do not start it and do not create
accounts yet. Only build it. On the old computer, skip this step.

```bash
docker compose build
```

Then give the script the path of your archive:

```bash
scripts/restore.sh backups/pdf-review-workspace-20261222T221213Z.tar
```

The script checks the archive, says what is in it and what is in the installation, loads the
data and starts the server. It unpacks the archive in the temporary directory first (`TMPDIR`, or
else `/tmp`). If the installation already has accounts or documents, it changes nothing and tells
you so. To delete them and use the backup instead:

```bash
scripts/restore.sh --replace backups/pdf-review-workspace-20261222T221213Z.tar
```

What to expect afterwards:

- Passwords, roles and open invitations are as they were at the time of the backup.
- People who were signed in at that time and use the same address stay signed in, even if they
  signed out after the backup.
- Edits that reached the server after the backup are lost. Browsers that have seen them notice
  that the server was restored and load its state. New marks and replies they had not sent yet are
  sent. Unsent changes to marks and replies from before the restore are listed under "Changes need
  attention", because the text they were based on may be a different one now.
- The application has to be the version that made the backup or a newer one. An older one works only if
  the database is the same in both. The script refuses a backup with a newer database.

Only restore archives that you made yourself. The checksums show accidental damage, but not that
somebody has changed the archive on purpose.

This was tested with new volumes and with `--replace`: sign-in, sessions from before the backup,
identical SHA-256 of the PDFs, marks, history and invitations, and also with damaged archives and
interrupted runs. With Node.js installed, `npm run test:backup` repeats most of these checks in a
Compose project of its own, without touching your installation.

## Put it on the internet with HTTPS

Browsers only allow offline storage and the other features this application needs on `localhost`
or over HTTPS. `deploy/compose.https.yaml` therefore adds [Caddy](https://caddyserver.com), a web
server that gets a certificate by itself and renews it.

Before you start:

- You need a host name whose DNS record points to the server, and ports 80 and 443 have to be
  reachable from the internet.
- Everybody who can open the address can create an account. This version has no setting to turn
  registration off. The quotas above apply to each account, not to all together, and the history of
  changes has none. If only certain people should get in, keep the server in a private network or VPN.

Write the host name and the list of Compose files to `.env`, so that every command on this page,
including the backup scripts, uses them:

```bash
cat >> .env <<'SETTINGS'
COMPOSE_FILE=compose.yaml:deploy/compose.https.yaml
PUBLIC_HOST=review.example.org
SETTINGS
docker compose up --detach --build --wait
```

If you have a `compose.override.yaml`, add `:compose.override.yaml` to the end of `COMPOSE_FILE`.
Docker Compose no longer includes it by itself when the list is given.

Browsers keep PDFs that were not shared separately for every address. Those opened at
`http://localhost:8090` do not appear at the new one. Everybody has to sign in there again.

The setup changes the following:

- Caddy listens on ports 80 and 443 and redirects HTTP to HTTPS. The application itself no longer
  has a port on the computer.
- Cookies are only sent over HTTPS, and browsers are told to use nothing else for 30 days (HSTS).
- The application only answers to `PUBLIC_HOST`.
- Caddy tells the application the address of the visitor, which the limit on sign-ins needs. The
  application believes this only from the network that it shares with Caddy, and Caddy discards such
  headers when they come from outside.

| Variable in `.env` | Default | Meaning |
| --- | --- | --- |
| `PUBLIC_HOST` | required | Host name in the address |
| `HTTP_PORT`, `HTTPS_PORT` | `80`, `443` | Ports on this computer. A public certificate needs the defaults. |
| `PROXY_SUBNET` | `172.30.255.0/28` | Network between Caddy and the application. Change it if your network uses these addresses. |

### Try it without a domain

For names that end in `.localhost`, `.local`, `.internal` or `.home.arpa`, Caddy creates a
certificate of its own. Browsers warn about it, because they do not know who issued it. For every
other name it requests a public one.

```bash
cat >> .env <<'SETTINGS'
COMPOSE_FILE=compose.yaml:deploy/compose.https.yaml
PUBLIC_HOST=review.localhost
HTTP_PORT=8081
HTTPS_PORT=8443
SETTINGS
docker compose up --detach --build --wait
```

Open <https://review.localhost:8443>. Caddy also logs an error, because it cannot install that
certificate as trusted inside its container. This has no effect. To check the connection without a
warning, use Caddy's root certificate:

```bash
docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt caddy-root.crt
curl --cacert caddy-root.crt https://review.localhost:8443/health/ready
rm caddy-root.crt
```

The redirect from HTTP leads to port 443 and therefore only works with the default ports.

To return to plain HTTP, stop the application with `docker compose down`, remove the lines from
`.env` and start it again. Accounts and documents stay. The certificates stay as well, until you
delete them with `docker volume rm pdf-review-workspace_caddy-data`.

### What was tested

With a `.localhost` name and Caddy's own certificate:

- Redirect to HTTPS, Secure cookies and HSTS in Chromium
- Upload and download of a PDF of exactly 25 MiB
- Live updates over a secure WebSocket, and refusal of connections from other origins
- The limit on sign-ins counts two clients separately, and a client that sends a forged
  `X-Forwarded-For` header does not escape it
- Backup and restore with this setup

Not tested: a public certificate for a real domain and its renewal, access from another computer,
IPv6 and HTTP/3. Docker on macOS and Windows can hide the visitors' addresses behind its own, and
then all of them share one limit on sign-ins. Docker Engine on Linux normally passes the addresses
on; that was not tested here either.

## Logs

```bash
docker compose logs app
docker compose logs --follow app
```

The server writes one JSON object per line: method, path, status and duration of each request, and
events such as a new account, a shared or deleted document, an accepted invitation or an account
locked after wrong passwords. Accounts and documents appear as IDs. Contents, titles, file names,
usernames, addresses, passwords, cookies and invitation links are not logged. The health check
appears every ten seconds as `/health/ready`.

Docker keeps at most 30 MB of logs per container and discards the oldest. They are deleted together
with the container, for example by an update.

`/health/live` answers while the server runs. `/health/ready` also checks the database and the
file storage, and suits an external monitor.

## What it does not do

- There is no administration page. A forgotten password cannot be reset, and accounts cannot be
  deleted from the application.
- It runs as one server process. Starting several copies of the `app` container is not supported,
  because limits and live connections are kept in memory.
- It does not limit the size of the database. The storage quota counts PDFs only. Every version of a
  comment stays in the history until the comment or the document is deleted. Somebody who sends long
  texts with a script, as fast as the limits allow, could add several hundred megabytes a minute.
  Watch the free disk space, and only let people in whom you trust.
- Data is not encrypted on the disk, and whoever runs the server can read it. See
  [privacy.md](privacy.md).

## Uninstall

To remove the containers but keep all data, so that a later start continues where you left off:

```bash
docker compose down
```

To delete everything, including all accounts, shared documents and comments:

```bash
docker compose down --volumes
docker image rm pdf-review-workspace:local
```

This cannot be undone. Archives in `backups/` stay, and so do copies in the browsers of people who
opened a shared document. The PostgreSQL and Caddy images and Docker's build cache stay as well,
because other projects may use them.
