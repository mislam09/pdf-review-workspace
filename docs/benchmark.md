# Benchmark

The application synchronizes single operations: "create this mark", "change this comment". This
benchmark measures how many bytes that takes, compared with two simpler designs, and how long the
server needs for a large batch. The documents and edits are generated. The results describe this
workload on one computer and are not a promise for others.

## Run it

You need Docker and the dependencies from `npm ci`.

```bash
npm run benchmark
```

The first run also builds the application image. After that it takes about a minute.

The script starts the shipped server and PostgreSQL with an empty database, in a Compose project
of its own (`pdf-review-workspace-benchmark`) on port 8292. Set `BENCHMARK_PORT` if that port is in use. The
only setting that differs from an installed copy is the limit on requests per minute, because the
script edits faster than people do. At the end, also after an error or Ctrl+C, it removes the
containers, volumes and image it created. An installed copy is not touched.

It writes the raw numbers to `benchmarks/results.json` and replaces the results section below.
Neither is edited by hand.

## Method

**Documents.** Three generated PDFs with text and pictures, of about 0.3, 3 and 15 MB. Each starts
with 100, 300 or 600 marks: two thirds are text highlights with their quote, the others areas and
notes. Four of ten have a reply.

**Edits.** Two accounts, alex and sam, take turns. Of 100 edits about 40 create a mark, 25 change a
comment, 15 resolve or reopen a mark, 15 are replies and 5 delete a mark. A fixed seed decides all
of this, so each run measures the same edits.

**Measured bytes.** The script does not imitate the client. It runs the client's own modules for
storage, edits, synchronization and serialization in Node.js and counts the JSON bodies that they
send and receive. For every edit these are the operation, the server's answer to it, the change as
fetched by the author, and the change as fetched by the other person. The HTTP headers of these
three requests are counted separately, and a second table includes them.

**Compared with the full state.** The simplest way to synchronize marks is to send all of them
after every edit. Its size is that of the same records in the same JSON, taken after each edit. It
counts twice: once sent by the author and once fetched by the other person. The answer to the
author is assumed to be empty, and the two requests are given the same headers on average. This
design is calculated from the measured states; nothing sends them. The column with gzip shows what
compression would do for it. The application itself does not compress its requests or answers, so
the operations are never counted compressed.

**Compared with the whole PDF.** This is the manual baseline: somebody sends the PDF to the other
person after every edit. It also counts twice, once for the upload and once for the download.

**Times.** Measured around the HTTP request, for a batch of 100 mixed operations, for fetching 200
changes and for fetching the complete state.

**Checks.** The same run also tests what the protocol promises. Two people edit the same marks at
the same time while requests and answers get lost, and afterwards both devices have to equal the
server. The same batch is delivered several times and may count only once. PostgreSQL is asked
directly for the number of changes and receipts. If a check fails, the script stops without writing
results.

## Results

<!-- results: written by npm run benchmark, do not edit -->

Measured on 2026-12-22 with `npm run benchmark`, seed 20260101, commit `9ce08734e83b`.

### Documents

| Document | PDF | Pages | At the start | After 100 single edits | After 100 more in a batch |
| --- | --- | --- | --- | --- | --- |
| Small | 0.3 MB | 12 | 100 marks, 39 replies | 135 marks, 50 replies | 181 marks, 59 replies |
| Medium | 3.1 MB | 60 | 300 marks, 119 replies | 340 marks, 129 replies | 369 marks, 137 replies |
| Large | 15.4 MB | 200 | 600 marks, 267 replies | 632 marks, 279 replies | 674 marks, 291 replies |

### Edits sent one at a time

Size of the JSON bodies per edit in kB, median (smallest to largest):

| Document | Operation sent | Outcome received | Own change fetched | Change fetched by the other person | All marks and replies | The same, gzip |
| --- | --- | --- | --- | --- | --- | --- |
| Small | 0.3 (0.2 to 0.9) | 0.2 (0.2 to 0.2) | 0.7 (0.5 to 1.2) | 0.7 (0.5 to 1.2) | 90.7 (76.6 to 101.9) | 14.6 (12.3 to 16.6) |
| Medium | 0.3 (0.2 to 0.9) | 0.2 (0.2 to 0.2) | 0.7 (0.5 to 1.2) | 0.7 (0.5 to 1.2) | 242.8 (227.1 to 254.3) | 36.9 (34.4 to 39.0) |
| Large | 0.3 (0.2 to 0.9) | 0.2 (0.2 to 0.2) | 0.7 (0.5 to 1.2) | 0.7 (0.5 to 1.2) | 476.0 (466.2 to 489.0) | 70.5 (69.0 to 72.6) |

Kinds of edits: small 40 create, 28 edit comment, 13 resolve, 14 reply, 5 delete; medium 46 create, 18 edit comment, 17 resolve, 13 reply, 6 delete; large 36 create, 29 edit comment, 16 resolve, 15 reply, 4 delete.

Total for 100 edits that one other person receives, and in brackets how it compares with the operations:

| Document | Operations | Full state per edit | Full state per edit, gzip | Whole PDF per edit (manual baseline) |
| --- | --- | --- | --- | --- |
| Small | 206.6 kB | 18,069.7 kB (87×) | 2,936.4 kB (14×) | 64.5 MB |
| Medium | 211.3 kB | 48,447.8 kB (229×) | 7,378.1 kB (35×) | 622.0 MB |
| Large | 204.9 kB | 95,412.8 kB (466×) | 14,143.8 kB (69×) | 3,073.3 MB |

The same with HTTP headers. Here a request and its answer have 1.6 to 1.8 kB of them, and an edit takes three requests with the operations and two with the full state:

| Document | Operations | Full state per edit | Full state per edit, gzip |
| --- | --- | --- | --- |
| Small | 713.5 kB | 18,407.7 kB (26×) | 3,274.3 kB (4.6×) |
| Medium | 718.2 kB | 48,785.8 kB (68×) | 7,716.0 kB (11×) |
| Large | 711.8 kB | 95,750.7 kB (135×) | 14,481.7 kB (20×) |

### 100 edits sent together

Total when the 100 edits go out in one request. The full state then has to be sent only once:

| Document | Operations | Full state once | Full state once, gzip | Whole PDF once (manual baseline) |
| --- | --- | --- | --- | --- |
| Small | 196.9 kB | 265.7 kB (1.3×) | 42.5 kB (0.2×) | 0.6 MB |
| Medium | 193.2 kB | 551.2 kB (2.9×) | 84.2 kB (0.4×) | 6.2 MB |
| Large | 198.9 kB | 1,041.9 kB (5.2×) | 155.6 kB (0.8×) | 30.7 MB |

### Times

Medium document, 20 repetitions each after 3 that are not counted, from sending the request to the last byte of the answer. The batches made the document grow from 481 marks, 178 replies to 1119 marks, 467 replies.

| Request | JSON body | Median | Range |
| --- | --- | --- | --- |
| Apply 100 operations | 35.3 kB sent | 40.2 ms | 32.3 to 48.4 ms |
| Fetch 200 changes | 133.8 kB received | 3.0 ms | 2.3 to 5.6 ms |
| Fetch the complete state | 853.3 kB received | 6.3 ms | 5.8 to 10.0 ms |

The answer to a fetch that finds nothing new has 52 bytes.

### Checks in the same run

- Convergence: two people made 200 edits in a document with few marks, at the same time and over a connection that lost requests (1) and answers (14). Afterwards both devices and the server held the same 17 marks and 21 replies. 7 edits conflicted with somebody else's, or built on one that did, and were kept on the device for a decision.
- One effect per operation: PostgreSQL held exactly one change, one receipt and one sequence number for each of the 185 accepted operations.
- Repeated delivery: the same batch of 100 operations was sent 5 times, three of them at once. It was applied once, and every answer named the same outcomes. A known operation ID with other content was refused.

### Environment

- Computer: Apple M6, 12 cores, 32 GiB memory, Darwin 27.2.0 arm64, load average 3.2 at the start
- Docker 29.5.2 on Ubuntu 24.04.4 LTS, 4 CPUs, 4.8 GiB memory
- ASP.NET Core 10.0.16, PostgreSQL 17.12, client modules in Node.js 22.23.5

<!-- end of results -->

## What follows from this

An operation is as large as the edit it describes, whatever the size of the document, while the
full state grows with the number of marks. The difference is therefore largest when people make
single edits in a document that already has many marks.

It is smaller in practice than the JSON alone suggests. The headers of the three requests weigh
more than a typical edit, so the second table is the one to look at for the setup on one computer,
which uses HTTP/1.1. It also becomes small when many edits are sent together, as after a long time
offline: a compressed full state is then smaller than the uncompressed operations.

Bytes were not the only reason for the design. Two people who send full states overwrite each
other's work, while operations with expected revisions can be merged and conflicts can be detected.

## What is not measured

- Headers that a browser adds by itself. Chromium 161 added about 0.5 kB to each request in a
  separate check, which makes the difference in the second table somewhat smaller still.
- HTTPS. With HTTP/2, which browsers use there, headers are compressed and repeated ones take little
  space, so the figures there should lie between the two tables. TLS and TCP are not counted at all.
- Signing in, antiforgery tokens, live notifications, the regular check for changes every 30
  seconds, and the first download of the PDF and its marks.
- Networks. Client and server run on the same computer, so the times contain no real latency.
- Other people working at the same time. This is not a load test.
- The browser. IndexedDB is replaced by an implementation in memory, and nothing is drawn.

With the same seed the sizes of the JSON bodies are the same in every run. Compressed sizes differ
slightly, because identifiers and times do. How many edits conflict in the check of convergence
depends on which requests happen to meet. The times depend on the computer and on what else it is
doing; the environment is listed with the results.
