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

The first run also builds the application image. After that it takes one to one and a half
minutes.
The script starts the shipped server and PostgreSQL with an empty database, in a Compose project
of its own (`prw-ops-benchmark`) on port 8292. Set `BENCHMARK_PORT` if that port is in use. At the
end, also after an error or Ctrl+C, it removes the containers, volumes and image it created. An
installed copy is not touched.

It writes the raw numbers to `benchmarks/results.json` and replaces the results section below.
Neither is edited by hand.

## Method

**Documents.** Three generated PDFs with text and pictures, of about 0.3, 3 and 15 MB. Each starts
with 100, 300 or 600 marks: two thirds are text highlights with their quote, the others areas and
notes. Four of ten have a reply.

**Edits.** Two accounts, alex and sam, take turns. Of 100 edits about 40 create a mark, 25 change a
comment, 15 resolve or reopen a mark, 15 are replies and 5 delete a mark. A fixed seed decides
everything, so each run makes the same edits.

**Measured bytes.** The script does not imitate the client. It runs the client's own modules for
storage, edits, synchronization and serialization in Node.js and counts the JSON bodies that they
send and receive. For every edit these are the operation, the server's answer to it, the change as
fetched by the author, and the change as fetched by the other person.

**Compared with the full state.** The simplest way to synchronize marks is to send all of them
after every edit. Its size is that of the same records in the same JSON, taken after each edit. It
counts twice: once sent by the author and once fetched by the other person. The answer to the
author is assumed to be empty. The column with gzip shows what compression would do for it; the
application itself does not compress its requests or answers.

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
<!-- end of results -->

## What follows from this

An operation is as large as the edit it describes, whatever the size of the document. The full
state grows with the number of marks. That is why the difference is largest for single edits in
documents with many marks, which is how people work while they are connected.

It becomes small when many edits are sent together, as after a long time offline. A compressed full
state can then be smaller than the operations. Bytes were not the only reason for the design,
though: two people who send full states overwrite each other's work, while operations with expected
revisions can be merged and conflicts can be detected.

## What is not measured

- HTTP headers, cookies, TLS and TCP. Every request adds some hundred bytes of headers, which
  matters more for small operations than for large bodies.
- Signing in, antiforgery tokens, live notifications, the regular check for changes every 30
  seconds, and the first download of the PDF and its marks.
- Networks. Client and server run on the same computer, so the times contain no real latency.
- Other people working at the same time. This is not a load test.
- The browser. IndexedDB is replaced by an implementation in memory, and nothing is drawn.

With the same seed the sizes of the JSON bodies are the same in every run. Compressed sizes differ
slightly, because identifiers and times do. The times depend on the computer and on what else it is
doing; the environment is listed with the results.
