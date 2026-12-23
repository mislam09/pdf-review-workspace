# Development and testing

## What you need

- Node.js 22, version 22.22.2 or later, which the test tools require. `.nvmrc` selects version 22 for
  CI and for version managers.
- .NET SDK 10.0.405 or a later 10.0.4xx release (`server/global.json`), for the server
- Docker with Docker Compose, for PostgreSQL in the server tests and for the end-to-end tests

The commands on this page were run on macOS with Node.js 22.23 and Docker Engine 29.5. CI is set up
for Ubuntu. Windows was not tried.

Install the client dependencies once, from the repository root:

```bash
npm ci
```

All dependency versions are fixed in `package-lock.json`, `server/Directory.Packages.props` and
the `packages.lock.json` files.

## Run it while you change it

Local documents need no server, so for work on the viewer this is enough:

```bash
npm run dev
```

Open <http://localhost:5173>. Until the server runs, the terminal shows proxy errors for `/api`.
They are harmless. For accounts and sharing, start a database and the server in two more terminals,
both in the repository root:

```bash
docker run --rm --name pdf-review-dev-db --publish 127.0.0.1:5439:5432 --env POSTGRES_DB=pdf_review --env POSTGRES_USER=pdf_review --env POSTGRES_PASSWORD=development-only-password postgres:17-alpine
```

```bash
dotnet run --project server/src/PdfReviewWorkspace.Api
```

The first `dotnet run` builds the server without showing any progress, which can take a minute. The
server creates its tables when it starts. The development page forwards `/api` and `/hubs` to
<http://localhost:5080>; set `API_ORIGIN` to use another address. The password above only protects a
database with test data on your own computer. A real installation generates a random one, see
[deployment.md](deployment.md).

The database is deleted when its container stops, because of `--rm`. Uploaded files and session keys
stay in `server/src/PdfReviewWorkspace.Api/data`, which Git ignores. You can delete that directory
together with the database.

Browsers do not separate cookies by port. Signing in on port 5173 therefore ends a session on port
8090 in the same browser, and the other way round. Use two browser profiles to avoid this, and also
to try sharing with two accounts.

There is no service worker during development. To try offline use, run the production build
with `docker compose up --detach --build --wait` and open <http://localhost:8090>.

## The local edition

```bash
npm run build:local
npm exec -w client -- vite preview --mode local-edition
```

The first command writes the finished website to `client/dist-local`. The second one serves it at
<http://localhost:4173/pdf-review-workspace/> to try it out.

To publish it, put the contents of that folder on a web server under `/pdf-review-workspace/`.
Working offline needs HTTPS or `localhost`. For another path, name it in the build, with a slash at
both ends:

```bash
BASE_PATH=/reader/ npm run build:local
```

`.github/workflows/pages.yml` builds and publishes it on GitHub Pages. The comment at its top names
the settings that this needs.

## Checks

| Command | What it does |
| --- | --- |
| `npm run typecheck` | TypeScript, all workspaces |
| `npm run lint` | ESLint, warnings count as errors |
| `npm test` | Client unit and component tests (Vitest) |
| `npm run build` | Production build of the full edition |
| `npm run build:local` | Production build of the local edition |
| `dotnet build --configuration Release` in `server` | Server build, warnings count as errors |
| `dotnet test --configuration Release` in `server` | Server tests; the integration tests start PostgreSQL 17 in a container |
| `npm run e2e` | End-to-end tests, see below |
| `npm run test:backup` | Backup and restore with a server and a database of their own; needs Docker, see [deployment.md](deployment.md#restore) |
| `node scripts/build-notices.mjs --check` | Third-party notices match the installed packages and what both builds contain |

CI is set up to run all of them for every push to `main` and every pull request.

A single test file, the first from the repository root and the second from `server`:

```bash
npm test -- tests/review/sharedReview.test.tsx
```

```bash
dotnet test --configuration Release --filter-class "*LiveTests"
```

`dotnet test` has to run in `server`, because `global.json` selects the test runner there.

### End-to-end tests

The tests use the production image, a real PostgreSQL database and Chromium. No other browser is
tested. The tests have their own Compose project, `pdf-review-workspace-e2e`, on port 8190, and
remove its containers and volumes when they finish. An installed copy on port 8090 is not touched.

```bash
npx playwright install chromium
npm run build:local
npm run e2e
```

Every test title starts with the ID of the requirement it demonstrates:

| ID | Demonstrates |
| --- | --- |
| E01 | A guest opens, searches and downloads a PDF without an account or an upload |
| E02 | Marks stay on their content through zoom, fit, reload, rotation and mixed page sizes |
| E03 | Import, marking and both exports work offline once the application is stored |
| E04 | Exports keep text and page sizes; marks line up in an independent PDF renderer and show the numbers of the report |
| E05 | Publishing keeps existing marks; an invited person gets access and nobody else |
| E06 | Simultaneous work by two people converges without duplicates |
| E07 | Offline work survives a reload and merges afterwards |
| E08 | Competing edits are both kept; deleted marks do not come back |
| E09 | A lost response does not create a second mark or skip another person's change |
| E10 | The server enforces roles, removal and invitation rules, also for connections that are still open |
| E11 | Ended sessions, removed access, restarts, missing live messages and interrupted uploads are recoverable |
| E12 | Unusable files, full storage, refused changes and refused or canceled uploads leave existing data intact |
| E13 | Removing, deleting and signing out are distinct and warn about unsent changes |
| E14 | Layout from phone to desktop, large text and high zoom, and a mark made, discussed and removed with the keyboard alone |
| E15 | The local edition works from a subdirectory, offline and without any API request |

To run a single test, name the workspace, so that npm passes the option on to Playwright:

```bash
npm run e2e -w tests/e2e -- --grep E07
```

Useful variables: `E2E_SKIP_BUILD=1` reuses the existing image, `E2E_KEEP_STACK=1` leaves the
containers running, `E2E_APP_PORT` and `E2E_PROJECT` change the port and the project's name.

Faults are not simulated inside the application. `tests/e2e/support/fault-proxy.ts` is a small
proxy that the tests put between browser and server; it can drop a response after the server has
finished its work. It is not part of the product. The exports are opened with PDFium, the
renderer used by Chrome, rather than with the libraries that produced them.

### Less frequent commands

| Command | What it does |
| --- | --- |
| `npm run screenshots` | Takes the pictures in `docs/images` again, with the same containers as the end-to-end tests |
| `npm run benchmark` | Measures synchronization, see [benchmark.md](benchmark.md) |

The pictures show the address of the server. Set `E2E_APP_PORT=8090` for the address of an installed
copy, as in the pictures of the repository. That copy must not be running then.

## Test files

`tests/fixtures/pdf` contains generated PDFs and `manifest.json` describes them, including the
exact position of every line of text. They contain no third-party content. To create them again:

```bash
npm run fixtures
```

`client/public/quickstart.pdf` is generated by `npm run quickstart`. Both scripts produce the
same bytes on every run. The two encrypted fixtures contain random data, so the script keeps
them as they are unless they are deleted first.

## Changing the database

After changing the model in `server/src/PdfReviewWorkspace.Api`, add a migration from the
`server` directory:

```bash
dotnet tool restore
dotnet ef migrations add DescribeTheChange --project src/PdfReviewWorkspace.Api --output-dir Persistence/Migrations
```

Never edit a migration that has been released. The same applies to the IndexedDB versions in
`client/src/storage/db.ts`.

## Changing the API

1. Change the server's request and response records.
2. Change the sample in `contracts/v1`; the server's `ContractTests` compares the two.
3. Change the schemas in `client/src/api/contract.ts`; the client's tests parse the samples.

## Where to start reading

[architecture.md](architecture.md) explains the design. In the code, this order works well:

1. `client/src/domain/model.ts`: what a mark is
2. `client/src/pdf/geometry.ts`: screen and page coordinates
3. `server/src/PdfReviewWorkspace.Api/Review/ReviewRules.cs`, then `OperationProcessor.cs`: the
   rules, and the transaction around them
4. `client/src/sync/outboxPlan.ts`, then `engine.ts` and `apply.ts`: the client's side of it
5. `client/src/sync/publish.ts`: a longer process that survives interruptions
6. `client/src/export/annotatedPdf.ts`: drawing into an existing PDF
