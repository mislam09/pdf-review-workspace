# Privacy and data handling

This page describes where your documents go. It applies to the application in this repository. If
somebody else runs a server for you, they are responsible for that server and its rules.

## Documents used without sharing

- An opened PDF, your marks and your comments are stored in this browser's own database on your
  device. Nothing is uploaded.
- This is also true while you are signed in. A document is only uploaded after you choose
  "Upload and share".
- The local edition has no server part at all. The website that delivers its files receives the
  usual requests for those files, but nothing about your documents.

## Shared documents

When you share a document, the server receives the original PDF, its title and file name, all
marks, comments and replies, the display names of the people involved and the times of changes.

- Everybody you invite can read all of this and keep a copy.
- The person who runs the server can technically read everything stored on it. There is no
  end-to-end encryption.
- Removing a person ends their access to the server at once. It cannot remove a copy that is
  already on their device or that they exported.
- "Delete for everyone" removes the document, its marks, history and file from the server.
  Backups made by the person who runs the server can still contain them.
- Deleting a comment also removes its text from the server's change history.

## Your account

The server stores your username, display name and a hash of your password. It does not ask for an
email address. A forgotten password cannot be reset in version 1.

The server writes technical logs with the request method, path (which can contain document IDs),
status code and duration. Comments, file names, passwords, cookies and invitation links are not
logged.

For every browser that is signed in, the server also stores a random ID and when it was last used,
to within a day. Signing out deletes this entry. If nobody signs out, it is deleted after the
session has expired, the next time anybody signs in.

## On your device

- Offline copies are not encrypted by the application. Anybody who can use your browser profile
  can read them. On a shared computer, sign out when you are done: signing out removes the shared
  documents of your account from the browser. Documents that you never shared stay.
- Browsers can delete website data when storage runs low, and some do so after weeks without
  use. The application asks the browser to keep the data, but the browser decides. Clearing
  website data deletes everything as well. Export reviews that matter.
- A private or incognito window forgets everything when it is closed.

## What the application does not do

There is no analytics, advertising or tracking. The application loads no fonts, scripts or other
files from third parties. PDFs cannot run scripts or contact websites while they are displayed.
