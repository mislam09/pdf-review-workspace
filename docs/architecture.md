# Architecture

This document explains how PDF Review Workspace is built and why. It is meant for somebody who
is about to change the code. It describes what exists; ideas that were left out are listed at
the end.

- [Overview](#overview)
- [Data model](#data-model)
- [Positions on a page](#positions-on-a-page)
- [Local storage and the outbox](#local-storage-and-the-outbox)
- [Synchronization](#synchronization)
- [Conflicts and deletion](#conflicts-and-deletion)
- [Publishing a local document](#publishing-a-local-document)
- [Accounts, roles and trust](#accounts-roles-and-trust)
- [Export](#export)
- [HTTP API](#http-api)
- [Files, migrations and operations](#files-migrations-and-operations)
- [Trade-offs and possible extensions](#trade-offs-and-possible-extensions)

## Overview

Two ideas shape everything else:

1. **The PDF never changes.** Marks, comments and replies are separate records that refer to a
   position on a page. Synchronizing a review therefore means exchanging small records. The file
   itself is only transferred when a device stores the document.
2. **The browser works on its own.** Every edit is first written to the browser's database, and
   the interface shows that database. The network only moves edits between that database and the
   server.

```mermaid
flowchart LR
  subgraph Browser
    UI[React interface] --> Commands[Review commands]
    Commands --> IDB[(IndexedDB<br/>documents, files, marks,<br/>replies, outbox)]
    IDB --> UI
    UI --> PDFJS[PDF.js worker]
    IDB --> Export[PDF and ZIP export]
    Sync[Sync engine] <--> IDB
    SW[Service worker<br/>application files only]
  end
  subgraph Server["ASP.NET Core server"]
    API[REST API] --> Rules[Review rules]
    Hub[SignalR hub]
    API --> Inspector[PDF inspection<br/>child process]
  end
  Sync <-->|operations, changes| API
  Hub -.->|something changed| Sync
  API --> Files[(PDF files)]
  Rules --> PG[(PostgreSQL)]
```

| Part | Where | Responsibility |
| --- | --- | --- |
| Domain types | `client/src/domain` | Marks, replies and operations, without any framework |
| PDF viewing | `client/src/pdf` | Rendering, text selection, search, coordinate conversion |
| Storage | `client/src/storage` | IndexedDB schema and all edits a person can make |
| Synchronization | `client/src/sync` | Outbox rules, sync engine, publishing, status |
| Export | `client/src/export` | Annotated PDF, comment report, ZIP |
| Session | `client/src/auth` | Who is signed in, and whose cached documents are shown |
| Interface | `client/src/app`, `library`, `review`, `sharing`, `ui` | Pages, dialogs and shared controls |
| Server | `server/src/PdfReviewWorkspace.Api` | One folder per topic: `Auth`, `Documents`, `Review`, `Sharing`, `Live` |

The same client code can be built in two editions. The full edition (`npm run build`) is served by
the server on the same origin as the API. The local edition (`npm run build:local`) is a set of
static files without accounts or sharing. The build flag `__LOCAL_EDITION__` leaves that code out of
the bundle.

## Data model

```mermaid
erDiagram
  users ||--o{ user_sessions : "is signed in with"
  users ||--o{ document_members : "has access through"
  users ||--o{ documents : owns
  users ||--o{ annotations : wrote
  users ||--o{ replies : wrote
  documents ||--|{ document_members : has
  documents ||--o{ invitations : has
  documents ||--o{ annotations : has
  documents ||--o{ changes : "history of"
  documents ||--o{ operation_receipts : "answers given for"
  annotations ||--o{ replies : has

  documents {
    uuid id PK
    uuid owner_id FK
    uuid publish_key "unique per owner"
    string sha256
    float[] page_boxes "visible area of every page"
    bigint latest_sequence
    timestamp published_at "null until publishing is complete"
  }
  document_members {
    uuid document_id PK
    uuid user_id PK
    string role "owner, reviewer, viewer"
  }
  annotations {
    uuid document_id PK
    uuid id PK
    uuid author_id FK
    int page_index
    string kind "highlight, area, note"
    jsonb geometry
    string color
    string body
    int revision
    bool resolved
    bool deleted
  }
  replies {
    uuid document_id PK
    uuid id PK
    uuid annotation_id FK
    uuid author_id FK
    string body
    int revision
    bool deleted
  }
  changes {
    uuid document_id PK
    bigint sequence PK
    uuid op_id "unique per document"
    jsonb state "the record after the change"
  }
  operation_receipts {
    uuid document_id PK
    uuid op_id PK
    uuid actor_id
    bytea payload_digest
    string status "accepted, conflict, rejected"
    bigint sequence
  }
  invitations {
    uuid id PK
    string role "reviewer, viewer"
    bytea token_hash
    timestamp expires_at
    timestamp accepted_at
    timestamp revoked_at
  }
```

The diagram leaves out some columns, such as times and names, and the tables that ASP.NET Core
Identity adds for accounts.

`annotations` and `replies` hold the current state. `changes` is the history with one row per
accepted change, numbered per document without gaps. Rows are only added. The one exception is a
deletion, which blanks the deleted text in the older rows. `operation_receipts` remembers how every
operation was answered. PostgreSQL enforces the essentials itself: unique keys, valid roles, one
owner per document, and that a deleted record carries no text.

## Positions on a page

All positions are stored in **PDF user space**: the coordinate system of the page's own content,
in points (1/72 inch), usually with the origin at the bottom left and y pointing up. Zoom,
window size and pixel density never enter a stored value, so there is nothing to convert when
they change.

Three properties of real PDFs make this less simple than it sounds:

- `/Rotate` turns the displayed page by 90, 180 or 270 degrees while the content keeps its
  coordinates.
- `/CropBox` can show only a part of the page, and its corner is often not at (0, 0).
- Text can run in any direction within a page.

A highlighted line is therefore stored as four corners (a *quad*), not as a rectangle, and the
corners are listed in the order the reader sees them: top left, top right, bottom right, bottom
left. `client/src/pdf/geometry.ts` is the only file that converts between screen and page. It
always moves whole corners through the transformation of the PDF.js viewport and never assumes
which corner has the smallest x.

The server reads each page's visible area during the upload and rejects marks that reach more than
one point outside it. The end-to-end tests compare marks with the known position of text in
generated files, using a conversion that was written separately from the application's; marks
have to match within 2 points on pages with every rotation and an offset crop box.

## Local storage and the outbox

IndexedDB holds six tables: `documents`, `files`, `annotations`, `replies`, `outbox` and `meta`.
Every row of a document names a **profile**: `local` for documents that were never shared, or
`user:<id>` for the shared documents of an account. The application shows the rows of `local` and of
the account in use, never those of another account. Local documents belong to the browser and are
visible to everybody who uses it. This decides what is displayed and is not a protection against
somebody who can open the browser's developer tools. `meta` remembers the account that was used last.

For a shared document, two things are stored separately:

- the **canonical rows**: marks and replies exactly as the server last reported them, together
  with a cursor, the sequence of the last applied change;
- the **outbox**: this device's own edits that are not yet part of the canonical rows.

What a person sees is always calculated: canonical rows plus the outbox applied on top
(`client/src/sync/project.ts`). No edit is ever written into the canonical rows directly. This
is why an edit that the server refuses can be shown next to the server's version.

An outbox operation goes through these states:

```mermaid
stateDiagram-v2
  [*] --> queued: edit saved
  queued --> queued: another edit is merged into it
  queued --> [*]: deleted before it was sent
  queued --> sent: about to be transmitted
  sent --> sent: no answer, sent again unchanged
  sent --> acked: accepted
  sent --> [*]: its change arrived before the answer
  sent --> conflict: somebody else was faster
  sent --> rejected: not allowed or not valid
  acked --> [*]: its change arrived
  conflict --> [*]: the author decided
  rejected --> [*]: the author decided
```

The state `sent` is stored *before* the request leaves. From then on the operation is frozen,
because the server may have processed it even if no answer arrives. Later edits to the same mark
become new operations that wait for it.

## Synchronization

```mermaid
sequenceDiagram
  participant A as Alex's browser
  participant S as Server
  participant DB as PostgreSQL
  participant B as Sam's browser
  A->>A: store edit in outbox, show it
  A->>S: POST operations (opId, expected revision, payload)
  S->>DB: lock document row
  S->>DB: receipt for opId? role? revision?
  S->>DB: update mark, append change 42, store receipt
  S->>DB: commit
  S-->>B: DocumentChanged (document, sequence 42)
  S->>A: accepted, sequence 42
  A->>S: GET changes?after=41
  S->>A: change 42
  A->>A: apply change, advance cursor, drop operation
  B->>S: GET changes?after=41
  S->>B: change 42
  B->>B: apply change, advance cursor
```

The paths in the diagram are below `/api/documents/{id}/`. `DocumentChanged` goes to every connected
browser that has subscribed to the document, Alex's included. The diagram leaves that one out.

These rules hold at all times:

1. **One transaction per batch.** The server locks the document row, then writes the changed
   records, their history entries and the receipts together. Sequences have no gaps, and a role cannot
   change halfway through.
2. **One effect per operation.** Each operation has an ID chosen by the client. If the same person
   repeats an ID with the same content, the server gives the original answer again; for a conflict it
   adds the version that is current now. A repeated ID with different content or from another person
   is refused. A lost response is therefore handled by simply sending the operation again.
3. **The cursor only moves over changes that were applied.** An accepted operation with sequence
   42 does not move the cursor to 42, because change 41 may be somebody else's and still
   missing. The operation stays in the outbox as `acked` until the feed delivers its change.
4. **Applying is atomic.** Canonical rows, cursor and the removal of finished operations are
   written in one IndexedDB transaction. A crash leaves either the old or the new state.
5. **One operation per mark at a time.** A second edit is sent after the first was accepted and
   its new revision is known. Operations on different marks travel together in batches of up
   to 100.

Live messages say only that something changed. They carry no content and may be lost. A client that
receives one does what it also does after every edit, after regaining a connection and when somebody
returns to the page: send the outbox, then ask for changes after its cursor. While the page is
visible, it repeats this every 30 seconds for the open document and for the list of documents. Other
documents follow when the list shows that they have changed or when they have unsent edits. If the
cursor does not fit the server's history, for example after the server was restored from a backup,
the client loads a complete snapshot, keeps its outbox, and sends accepted edits again that the
restored server no longer knows.

Failed attempts are repeated with growing, randomized pauses of up to a minute, or longer if the
server asks for it. Only one browser tab synchronizes a document at a time, coordinated with the Web
Locks API.

"Up to date" requires an empty outbox and a successful exchange since the connection was last lost
(`client/src/sync/status.ts`).

## Conflicts and deletion

Every record has a **revision** that grows with each change. An edit names the revision its
author was looking at. If the server has a newer one, it changes nothing and answers with a
conflict that contains the current version. The client keeps the author's text and shows both
versions. Choosing "Use my version" creates a new operation based on the version that was
shown, so a third edit in the meantime leads to a new conflict instead of a silent overwrite.

Edits of different marks never conflict. Resolving a thread and editing its comment count as edits of
the same record, so an owner who resolves a mark can cause a conflict for its author.

A deleted mark stays in the database as an empty **tombstone**. Any later operation on it is
answered with "this was deleted", whatever revision it names, so an old edit from a device that was
offline cannot bring the mark back. The replies are deleted with it. Restoring creates a new mark
with a new ID, and only when the author asks for it. Deleting also removes the text from the change
history.

## Publishing a local document

Nothing leaves the device until somebody chooses "Upload and share". Publishing then has three
recorded stages:

1. **Upload.** The file is sent with the local document's ID as *publish key*. The server accepts
   one document per owner and key, so repeating an upload whose answer was lost returns the same
   document.
2. **Transfer of marks.** Existing marks and replies are sent as ordinary operations with IDs
   that were fixed at the start. The document has no other members yet and invitations are
   refused.
3. **Completion.** The server sets `published_at`. The browser then replaces the local document
   with the shared one in a single transaction.

The stage is stored in the browser before each step, so closing the tab at any point is
harmless. The upload can be continued or canceled later. Editing is paused meanwhile so that
the marks on the server are exactly those the person saw.

On the server, an upload is written to a temporary file while its SHA-256 is calculated. The file is
flushed to disk, compared with the checksum that the browser sent, and inspected. Then the rows are
inserted, the file is moved into place, and only after that is the transaction committed. A document
row thus never exists without its file. A file without a row can remain after a crash. A job that
runs at start-up and every hour removes such files once they are six hours old.

## Accounts, roles and trust

| | Owner | Reviewer | Viewer |
| --- | :-: | :-: | :-: |
| Read the PDF, marks and replies | ✓ | ✓ | ✓ |
| Add marks and replies | ✓ | ✓ | |
| Edit own marks and replies | ✓ | ✓ | |
| Resolve own marks, delete own marks and replies | ✓ | ✓ | |
| Resolve anybody's marks, delete anybody's marks and replies | ✓ | | |
| See who has access | ✓ | ✓ | ✓ |
| Rename, invite, remove people, delete the document | ✓ | | |

Nobody can change the words of another person, not even the owner. The client hides actions that are
not allowed, but the server decides (`Documents/DocumentAccess.cs` and `Review/ReviewRules.cs`). To
somebody without access, a document looks exactly like one that does not exist.

- **Passwords** are hashed with PBKDF2 (HMAC-SHA-512, 210,000 iterations) by ASP.NET Core
  Identity. Ten wrong passwords in a row lock an account for five minutes.
- **The session** is an entry in the database that signing out deletes, so that a copied cookie
  stops working as well. The cookie that names it is encrypted and hidden from scripts (`HttpOnly`,
  `SameSite=Strict`). State-changing requests also need an antiforgery token in a header.
- **Invitations** are single-use links that expire after seven days. The token consists of 32 random
  bytes, and the database stores only its SHA-256. The token is in the part of the address after
  `#`, which browsers do not send to servers, so it does not appear in access logs.
- **Uploaded PDFs are untrusted.** The server reads them in a separate process with limits on
  time and memory. The browser displays them with PDF.js as pictures with selectable text. Scripts,
  links and form fields inside a PDF do nothing. The server also sends a Content Security Policy that
  keeps the page from loading anything from other addresses. The local edition has no such header.
- **Comments are plain text** and are never interpreted as HTML.
- **Offline copies are not encrypted.** Anybody who can use the browser profile can read them.
  The server can read everything it stores; there is no end-to-end encryption.

While offline, the browser shows the documents of the account that was last used. That only
decides what is displayed; the server checks every request on its own.

## Export

Both exports are produced in the browser and work offline.

- **Annotated PDF.** Marks are drawn into a copy of the original with pdf-lib, using the stored
  user space positions directly. The original page content, its text and the page sizes stay as
  they are. Highlights use the *Multiply* blend mode so that text remains readable. Numbers are
  drawn as outlines, so text search and copying in the exported file return only the text of the
  document.
- **Review bundle.** A ZIP with the annotated PDF and `comments.txt`, a UTF-8 list of all threads
  whose numbers match the numbers in the PDF.

Numbers count the marks by page and then by age (`client/src/export/numbering.ts`). They are
calculated from the marks that exist and never stored, so they change when marks are added or deleted.

Marks become part of the page. They are not PDF annotation objects that other programs could
edit. A digital signature in the original is no longer valid in the exported copy, and the
export dialog says so.

Some PDFs contain pages that are never finished: a coordinate system is not restored, a hidden
layer is not closed, or the data is cut off. `client/src/export/pageContent.ts` closes what is open
or leaves out the unfinished part, so that marks are drawn where they were made. The export uses
another PDF library than the display. When a PDF is added, the application therefore compares the
size and rotation of every page in both and refuses a file that they read differently.
Annotations and form fields of the original are kept. PDF readers draw them above the page, so they
can cover a mark.

## HTTP API

All paths start with `/api`. Bodies are JSON except for the upload, which is a multipart form.
Errors follow RFC 9457 (`application/problem+json`) with a stable `code`.

| Method and path | Purpose |
| --- | --- |
| `GET auth/antiforgery` | Token and header name for state-changing requests |
| `GET auth/session` | Current account and server limits |
| `POST auth/register`, `auth/login`, `auth/logout` | Accounts |
| `GET documents` | Documents the account is a member of |
| `POST documents` | Upload a PDF |
| `GET`, `PATCH`, `DELETE documents/{id}` | Details, rename, delete for everyone. With `?onlyIfUnpublished=true`, `DELETE` cancels an upload |
| `POST documents/{id}/publish/complete` | Finish publishing |
| `GET documents/{id}/file` | The original PDF |
| `GET documents/{id}/snapshot` | All marks and replies with their sequence |
| `GET documents/{id}/changes?after=&limit=` | Changes after a sequence, 1 to 500 at a time, 200 by default |
| `POST documents/{id}/operations` | 1 to 100 operations |
| `GET`, `DELETE documents/{id}/members[/{userId}]` | Members |
| `GET`, `POST`, `DELETE documents/{id}/invitations[/{invitationId}]` | Invitations |
| `POST invitations/preview`, `invitations/accept` | Use an invitation link |

`/hubs/review` is the SignalR hub with the methods `Subscribe` and `Unsubscribe` and the messages
`DocumentChanged` and `AccessChanged`. `/health/live` and `/health/ready` report the state of the
process and of its database and storage.

`contracts/v1` contains a JSON sample of every body. The client tests parse the samples and the
server tests reproduce them, so a field that is renamed on one side only breaks a test.

## Files, migrations and operations

- PDFs are stored as `documents/<document id>.pdf` in the data volume, readable only by the server's
  user. No path ever contains a name that a client sent.
- The keys that encrypt session cookies are in the same volume, so restarts do not sign people
  out.
- EF Core migrations run at start-up. The IndexedDB schema has version numbers of its own; a
  released version is never edited, only followed by a new one.
- The service worker caches application files only. API answers and PDFs are never put into its
  cache. A new version is offered to the user and takes over after they agree. The development server
  has no service worker.

[deployment.md](deployment.md) covers installation, HTTPS and backups.

## Trade-offs and possible extensions

| Decision | Reason | Price |
| --- | --- | --- |
| Whole-record conflicts instead of merging text (CRDT, operational transformation) | Comments are short and have one author, so conflicts are rare and a person can decide | Two devices of one person can conflict |
| One lock per document | Simple ordering that is easy to reason about | Writes to one document happen one after the other |
| Live connections and request limits in memory | No additional service to run | The server has to be a single process |
| Full state in every change instead of differences | Applying a change needs no earlier version | A few hundred bytes more per change |
| Sessions are listed in the database | Signing out ends every copy of a cookie, but no other browser | One small query per request, and nobody can sign out while the database is down |
| History and receipts are kept | A device can return after months and still synchronize safely | The database grows with every change |
| Marks drawn into the exported page | They look the same in every reader | They cannot be edited in other programs |

Possible extensions that were deliberately left out of version 1: exporting real PDF
annotations, a compacted change history, several server processes with a shared message bus, and
moving marks to a revised version of a PDF.
