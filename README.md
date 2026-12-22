# PDF Review Workspace

Read, highlight and comment on PDFs in your browser, even offline, and review them together with
people you invite.

![A document with highlights, an area mark and a discussion in the comment list](docs/images/review.png)

## Run the full application

Sharing needs a server. With [Docker](https://docs.docker.com/get-started/get-docker/)
installed, download this repository and run in its folder:

```bash
docker compose up --detach --build --wait
```

Then open <http://localhost:8090>. The first start takes a few minutes. Passwords for the database are
generated for you, and your data is kept when you restart.

To stop it:

```bash
docker compose down
```

The application is reachable only from your own computer at first. To review with people on other
devices, it needs a domain name with HTTPS; [docs/deployment.md](docs/deployment.md) explains this, along with
updates and backups.

## What it does

- **Review a PDF.** Highlight text, mark areas of pictures and scans, add notes, reply, and
  resolve what is done. Search the text of the whole document.
- **Work anywhere.** After the first visit it opens without a connection. Everything is saved in
  your browser as you go.
- **Share privately.** Upload a document when you decide to, and invite people one by one to
  comment or only read. Changes made offline are combined later. If two versions of a
  comment collide, you see both and choose.
- **Take it with you.** Export the PDF with all marks drawn in, alone or together with a text file of the
  comments. The original file always stays unchanged.

The [user guide](docs/user-guide.md) describes every step.

## Good to know

- **Browsers:** tested with current Chromium, the basis of Chrome and Edge. Other browsers have not
  been tested.
- **Files:** up to 25 MiB and 250 pages. PDFs with a password or restricted permissions cannot be opened.
- **Your data:** documents that you do not share exist only in your browser. Clearing website data
  deletes them, so export what matters. Offline copies are not encrypted, and whoever runs a
  server can read what is shared on it. Details are in [Privacy and data handling](docs/privacy.md).
- **Exports:** marks are drawn onto the page. Other programs display them but cannot edit them.
- **Accounts:** there is no password reset yet.

## For developers

The client is a progressive web app in TypeScript with React and PDF.js. The server uses ASP.NET
Core 10 and PostgreSQL. Every edit goes to the browser's database first; a sync engine exchanges
small operations with the server afterwards.

```mermaid
flowchart LR
  UI[Interface] <--> IDB[(IndexedDB)]
  IDB <--> Sync[Sync engine]
  Sync <-->|operations and changes| API[ASP.NET Core API]
  API --> PG[(PostgreSQL)]
  API --> Files[(PDF files)]
  API -.->|live hints| Sync
```

| | |
| --- | --- |
| [Architecture](docs/architecture.md) | Design, sync protocol, coordinates, security and trade-offs |
| [Development and testing](docs/development.md) | Setup, commands, and what each end-to-end test demonstrates |
| [Benchmark](docs/benchmark.md) | Measured size of synchronization compared with two alternatives |
| [Deployment](docs/deployment.md) | Settings, HTTPS, updates, backup and restore |

## License

[MIT](LICENSE). Third-party components keep their own licenses, listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
