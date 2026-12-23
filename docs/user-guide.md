# User guide

- [Open a PDF](#open-a-pdf)
- [Mark and comment](#mark-and-comment)
- [Work without a connection](#work-without-a-connection)
- [Export a review](#export-a-review)
- [Share a document](#share-a-document)
- [Accept an invitation](#accept-an-invitation)
- [What the status means](#what-the-status-means)
- [When two versions collide](#when-two-versions-collide)
- [Remove or delete a document](#remove-or-delete-a-document)
- [Limits](#limits)

**What needs a connection:** the first visit, signing in and out, sharing, accepting an
invitation and exchanging changes. Everything else works offline. The local edition has no
accounts and no sharing; the sections about them apply only to the full application on a server.

## Open a PDF

1. Choose **Open PDF** on the *Documents* page, or drop a file onto the page.
2. The document opens on its first page. It is now stored in this browser, and only there.

New here? **Open the quickstart guide** opens a short real PDF to try things on.

In the toolbar you can change the page, the zoom, and choose **Fit width** or **Fit page**.
**Search in document** finds text on all pages. A scanned page is a picture and contains no text to
search or select, but you can still mark areas and add notes.

## Mark and comment

Choose a tool and a color in the toolbar.

| Tool | How to use it |
| --- | --- |
| **Highlight text** | Drag across the text. |
| **Highlight area** | Drag a rectangle. Useful for pictures and scans. |
| **Add note** | Click a position, write a comment and choose **Save note**. |
| **Select** | Read, select text and open existing marks. |

You can also select text first and then choose **Highlight selection**.

Every mark has a number. The same number appears on the page, in the *Comments* list and in
exports. Select a mark on the page or in the list to:

- **Add comment** or **Edit comment**
- **Reply**
- **Change color**
- **Resolve** a finished discussion, and **Reopen** it if needed
- **Delete mark**, which also deletes its replies

**Unresolved** above the list hides finished discussions. In a narrow window, the
**Comments** button opens the list.

Every change is saved immediately.

### With the keyboard

Tab moves between controls and the arrow keys change the tool and the color. With **Highlight area** or
**Add note** active, move to the page with Tab, position the marker with the arrow keys and press Enter.
Escape cancels.

## Work without a connection

After the first complete visit, the application opens without a connection. You can then open
new PDFs, mark, comment and export as usual.

To give it an icon of its own, use your browser's install function, for example the install icon in the
address bar of Chrome or Edge.

Your browser stores the documents, so clearing website data deletes them. Export what
you need to keep.

## Export a review

Open **Download** and choose **Export review**.

- **Annotated PDF** is a copy of the document with all marks and their numbers drawn on the pages.
- **Review bundle (ZIP)** contains that PDF and `comments.txt` with all comments and replies. The numbers
  match.

**Download original** always gives you the unchanged file.

The marks in the exported PDF are part of the page, so other programs show them but cannot edit
them. If the original has a digital signature, it is no longer valid in the exported copy.

Annotations and form fields that the PDF had before stay in the exported copy and can cover one of
your marks. Links and scripts in a PDF do nothing in this application, but they are still in every
copy, and another program may run them.

## Share a document

1. Open the document and choose **Share**. Create an account or sign in if you are asked to.
2. Choose **Upload and share**. This sends the PDF with all its marks and comments to the server.
   Until then nothing leaves your device.
3. Choose a role: a **Reviewer** can mark and comment, a **Viewer** can only read.
4. Choose **Create invitation link**, then **Copy link**, and send the link to one person.

Each link works once and expires after seven days. Create one link per person.

If the upload is interrupted, the document stays as it is on your device. Choose **Continue**
later, or **Cancel upload**.

As the owner you can see everybody with access in the same dialog, remove people and revoke
unused links. You can resolve and delete anybody's marks, but you cannot change what others wrote.

## Accept an invitation

1. Open the link you received.
2. Create an account or sign in.
3. Check the document's name and who invited you, then choose **Accept invitation**.

The document is downloaded and can then be used offline as well.

## What the status means

| Status | Meaning |
| --- | --- |
| **Saved on this device** | A document that is not shared |
| **Synchronizing** | Changes are being exchanged |
| **Up to date** | Everything has been exchanged with the server |
| **Offline** | No connection; your changes are safe on this device and will be sent later |
| **Sign in to synchronize** | Your session has ended; sign in again to send your changes |
| **Changes need attention** | The server did not accept a change and you need to decide |

Select the status for details and to try again at once.

## When two versions collide

Only you can edit your comments, so this happens mostly when you use two devices. If the same
comment was changed on both, nothing is overwritten. *Changes need attention* shows both versions:

- **Keep the server version** discards the text from this device.
- **Use my version** replaces the version on the server.

If the mark was deleted in the meantime, choose **Restore as a new mark** to add yours again, or
**Discard my change**.

## Remove or delete a document

Open the menu next to a document's name on the *Documents* page.

- **Remove from this device** frees the space in this browser. A shared document stays on the server
  and can be downloaded again. A document that was never shared is deleted for good.
- **Delete for everyone** removes a shared document from the server, for all people. Only its
  owner can do this.

**Sign out** removes all shared documents of your account from this browser. If some changes have
not been sent yet, you are asked first.

## Limits

- PDF files up to 25 MiB and 250 pages
- No password-protected or permission-restricted PDFs
- 20 shared documents and 250 MiB per account, unless the person who runs the server changed this
- A forgotten password cannot be reset
