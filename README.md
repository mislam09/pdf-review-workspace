# PDF Review Workspace

Read, highlight and comment on PDFs in your browser, even offline, and review them together with
people you invite.

![Page 2 of the quickstart guide with a highlight, a marked area and a note, and the comments of two people beside it](docs/images/review.png)

## Try it

**[Open PDF Review Workspace — local edition](https://mislam09.github.io/pdf-review-workspace/)**

The local edition runs in your browser. It is the same reader for one person on one device, without
accounts and sharing. Nothing you open is uploaded. Choose **Open the quickstart guide** if you have
no PDF at hand.

## Run your own server

The complete application adds accounts, sharing and synchronization. You need
[Docker](https://docs.docker.com/get-started/get-docker/) with Docker Compose. Download this
repository, open a terminal in its folder and run:

```bash
docker compose up --detach --build --wait
```

The first start downloads and builds everything, which can take several minutes. When the command
has finished, open <http://localhost:8090>. You can open a PDF right away. An account is needed only
for sharing.

To stop the application:

```bash
docker compose down
```

Accounts and shared documents are kept for the next start.

At first, only the computer it runs on can reach the application. To review with people on other
devices, it needs a host name and HTTPS. [Running your own server](docs/deployment.md) explains
this, along with updates and backups.

The local edition is a set of static files that any web server can deliver.
[Development and testing](docs/development.md#the-local-edition) describes how to build it.

## What it does

- **Review a PDF.** Highlight text, mark areas of pictures and scans, add notes, reply, and
  resolve what is done. Search the text of the whole document.
- **Work offline.** Once the *Documents* page says that the application is ready to work offline, it
  opens without a connection. Documents and marks are saved in your browser as you go.
- **Share privately.** A document is uploaded only when you decide to share it. You invite people
  one by one, to comment or only to read. Changes made offline are combined later. If two versions
  of a comment collide, you see both and choose.
- **Take it with you.** Export the PDF with all marks drawn in, alone or together with a text file
  of the comments. The original file is never changed.

The [user guide](docs/user-guide.md) describes every step.

## Good to know

- **Browsers:** tested with Chromium only, the basis of Chrome and Edge. Safari and Firefox were
  not tested. Phone and tablet layouts were tested in windows of that size, not on real devices.
- **Files:** up to 25 MiB and 250 pages. PDFs with a password or restricted permissions cannot be
  opened. Text in scans is not recognized. Links and form fields inside a PDF are shown but cannot
  be used.
- **Your data:** documents that you do not share exist only in your browser. Clearing website data
  deletes them, so export what matters. Offline copies are not encrypted, and whoever runs a server
  can read what is shared on it. See [Privacy and data handling](docs/privacy.md).
- **Exports:** marks are drawn onto the page. Other programs show them but cannot edit them.
- **Accounts:** a forgotten password cannot be reset. Everybody who can reach a server can create
  an account on it.

## For developers

The client is a progressive web app in TypeScript with React and PDF.js. The server uses ASP.NET
Core 10 and PostgreSQL. Every edit goes to the browser's database first; a sync engine then
exchanges small operations with the server.

```mermaid
flowchart LR
  UI[Interface] <--> IDB[(IndexedDB)]
  IDB <--> Sync[Sync engine]
  Sync <-->|operations and changes| API[ASP.NET Core API]
  API --> PG[(PostgreSQL)]
  API --> Files[(PDF files)]
  API -.->|something changed| Sync
```

With Node.js installed, two commands start the client for work on everything that needs no server:

```bash
npm ci
npm run dev
```

| Document | Contents |
| --- | --- |
| [Development and testing](docs/development.md) | Setup with a server, all checks, and what each end-to-end test demonstrates |
| [Architecture](docs/architecture.md) | Data model, sync protocol, coordinates, security and trade-offs |
| [Benchmark](docs/benchmark.md) | Measured size of synchronization compared with two simpler designs |
| [Running your own server](docs/deployment.md) | Settings, HTTPS, updates, backup and restore |

## License

[MIT](LICENSE). Third-party components keep their own licenses, listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
