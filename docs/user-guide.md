# User guide

- [Open a PDF](#open-a-pdf)
- [Mark and comment](#mark-and-comment)
- [Work without a connection](#work-without-a-connection)
- [Export a review](#export-a-review)
- [Share a document](#share-a-document)
- [Accept an invitation](#accept-an-invitation)
- [Use another device](#use-another-device)
- [What the status means](#what-the-status-means)
- [When two versions collide](#when-two-versions-collide)
- [Rename, remove or delete a document](#rename-remove-or-delete-a-document)
- [Sign out](#sign-out)
- [Limits](#limits)

The *Documents* page is the start page. **Library** leads back to it from an open document.

There are two editions. The full application, which `docker compose up` starts, has everything on
this page. The local edition is a website without accounts and sharing, so the sections about them
do not apply to it. Its *Documents* page says "This edition works on one device."

## Open a PDF

1. Choose **Open PDF** on the *Documents* page, or drop a file onto the page.
2. The document opens on its first page. It is now stored in this browser, and only there.

If you choose several files at once, they are added to the list without being opened.

While the list is empty, **Open the quickstart guide** opens a PDF of three pages to try things on.

![The Documents page with one document that is only on this device and two shared ones](images/library.png)

One page is shown at a time. In the toolbar you can go to another page, change the zoom, and choose
**Fit width** or **Fit page**. **Search in document** finds text on all pages. A scanned page is a
picture and contains no text to search or select, but you can still mark areas and add notes.

In a wide window the tools in the toolbar have short names: **Text** and **Area** are the two highlight
tools, and **Note** is **Add note**. In a smaller window they are icons. Rest the pointer on one to see
its full name.

## Mark and comment

Choose a tool and a color in the toolbar.

| Tool | How to use it |
| --- | --- |
| **Select** | Read, select text and open existing marks. |
| **Highlight text** | Drag across the text. |
| **Highlight area** | Drag a rectangle. Useful for pictures and scans. |
| **Add note** | Click a position, write a comment and choose **Save note**. |

The two highlight tools stay active until you choose another one. You can also select text first
and then choose **Highlight selection**.

Every mark has a number. The same number appears on the page, in the *Comments* list and in
exports. Numbers follow the pages, so they can change when marks are added or deleted.

Select a mark on the page or in the list to work on it:

- **Add comment** or **Edit comment**
- **Reply**
- **Resolve** a finished discussion, and **Reopen** it if needed
- **Change color** and **Delete mark**, the two icons at the top right of the comment

Deleting a mark also deletes its replies and cannot be undone. You are asked first if this would
delete replies or the words of somebody else.

**Unresolved** above the list hides finished discussions.

Every mark is saved at once. Comments and replies are saved when you choose the button below the
text field or press Ctrl+Enter (Cmd+Enter on a Mac).

In a narrow window, for example on a phone, the tools are at the bottom, also with short names.
**Selection** is **Highlight selection**, and **Comments** opens the list. On a touch screen, press and hold to select text, then choose
**Selection**.

<img src="images/phone.png" alt="A page with marks in a narrow window, with the tools at the bottom" width="260">

### With the keyboard

- Tab moves between the controls. The arrow keys change the tool and the color.
- With **Highlight area** or **Add note** chosen, press Enter on the tool, or on one of the colors, until
  a crosshair appears in the middle of the page. In a narrow window, Enter on **Color** opens the
  colors, and Tab leads to them. The arrow keys move the crosshair, together with Shift in small steps.
- Press Enter once more to place a note, or to set the first corner of an area. For an area, move to
  the opposite corner and press Enter again.
- Escape cancels, and leaves the tool when there is nothing to cancel.
- On the page, Page Up and Page Down turn the pages. The tool stays chosen. Press Enter as before to
  use it on the new page.
- Ctrl+F (Cmd+F on a Mac) goes to the search field.

Highlighting text needs a pointer. With the keyboard you can mark the same place as an area.

The application was checked with the keyboard alone, with text of twice the size, at a zoom of 400%
and with the forced colors of high-contrast themes, all in Chromium. It was not checked with a
screen reader.

## Work without a connection

On the first visit, the browser stores the application on your device. Wait until the *Documents*
page says: "The application is ready to work offline." From then on, the application opens without a
connection, and you can open new PDFs, mark, comment, search and export as usual.

These things need a connection to the server:

- the first visit, and getting a new version of the application
- creating an account, signing in and signing out
- sharing a document, and inviting or removing people
- accepting an invitation, and opening a shared document for the first time on a device
- renaming or deleting a shared document
- exchanging changes with other people

Without a connection, the application says that these things are not possible now.

To give the application an icon and a window of its own, use your browser's install function, for
example the install icon in the address bar of Chrome or Edge. This is optional.

Your browser stores the documents. Clearing website data deletes them, and another browser or
device does not have them. Export what you need to keep.

## Export a review

Open **Download** and choose **Export review**, then one of these:

- **Annotated PDF** is a copy of the document with all marks and their numbers drawn on the pages.
  The comments are not in it.
- **Review bundle (ZIP)** contains that PDF and `comments.txt`, a list of all comments and replies.
  The numbers in the list are the ones on the pages.

**Download original** always gives you the unchanged file under its original name.

The marks in the exported PDF are part of the page, so other programs show them but cannot edit
them. If the original has a digital signature, it is not valid in the exported copy.

Annotations and form fields that the PDF had before stay in the exported copy and can cover one of
your marks. Links and scripts in a PDF do nothing in this application, but they are still in every
copy, and another program may run them.

## Share a document

1. Open the document and choose **Share**. If you are not signed in, choose **Sign in**. If you
   have no account yet, choose **Create account** there. Other people see the display name that you
   enter. The password needs at least 10 characters. Keep it safe, because it cannot be reset.
2. Choose **Upload and share**. This sends the PDF with all its marks and comments to the server.
   Until then nothing leaves your device.
3. When the upload is complete, choose **Invite people**, or **Share** again.
4. Choose a role. A **Reviewer** can mark and comment, a **Viewer** can only read.
5. Choose **Create invitation link**, then **Copy link**, and send the link to one person yourself.
   The application sends no messages.

Each link works once and expires after seven days. Create one link per person, and copy it before
you close the window, because it is not shown again.

A link starts with the address at which you opened the application. If that is `localhost`, the link
only works on the same computer. [Running your own server](deployment.md) explains how to make the
application reachable for others.

![The Share document window with the people who have access and an unused invitation](images/sharing.png)

Everybody with access can see who else has it. As the owner you can also remove people and revoke
unused links here. The marks of a removed person stay. You can resolve and delete anybody's marks,
but you cannot change what others wrote.

You cannot change marks while a document is being uploaded. If the connection is lost, the
document stays as it is on your device and the upload continues when the connection is back. You can
also choose **Continue**, or **Cancel upload** to keep the document to yourself.

After sharing, marks that you made before show the time of the upload.

## Accept an invitation

1. Open the link you received.
2. Sign in, or create an account.
3. Check the document's name and who owns it, then choose **Accept invitation**.

The document is downloaded and can then be used offline as well. If you reload the page before
accepting, open the link again.

## Use another device

Sign in there with the same account at the same address. Your shared documents appear in the list as
"Not on this device" and are downloaded when you open them. Documents that you did not share stay
on the device where you opened them.

## What the status means

The status is at the top of an open document. Select it for details and to try again at once.

| Status | Meaning |
| --- | --- |
| **Saved on this device** | The document is not shared |
| **Synchronizing** | Changes are being exchanged |
| **Up to date** | Everything has been exchanged with the server |
| **Offline** | The server cannot be reached. Your changes are safe on this device and will be sent later |
| **Sign in to synchronize** | You are signed out. Sign in again to send your changes |
| **Changes need attention** | The server did not accept a change, or you no longer have the access you had |

![A document without a connection. The status says that one change will be sent later](images/offline.png)

## When two versions collide

Only you can edit your comments, so this mostly happens when you use two devices. It can also happen
when the owner resolves or deletes a mark while you change it. Nothing is overwritten. *Changes need
attention* at the top of the comments shows both versions:

- **Keep the server version** deletes your version from this device.
- **Use my version** replaces the version on the server for everyone.

![Both versions of a comment, with a button for each choice](images/conflict.png)

If the mark was deleted in the meantime, choose **Restore as a new mark** to add yours again, or
**Discard my change**.

This applies to different devices and browsers. If you edit the same comment in two tabs of one
browser, the text saved last replaces the other.

## Rename, remove or delete a document

Open the menu with the three dots at the end of a document's row on the *Documents* page.

- **Rename** changes the title. The original keeps its file name. Only the owner can rename a
  shared document.
- **Remove from this device** frees the space in this browser. A shared document stays on the server
  and can be downloaded again. A document that was never shared is deleted for good.
- **Delete for everyone** removes a shared document from the server, for all people. Only its
  owner can do this.

If the owner removes you or deletes the document, the copy on your device can still be read and
exported until you remove it.

## Sign out

**Sign out** is in the menu behind your name on the *Documents* page. It removes all shared
documents of your account from this browser. If some changes have not been sent yet, you are asked
first and can export them. Documents that you did not share stay, and everybody who uses this
browser profile can open them.

## Limits

- PDF files up to 25 MiB and 250 pages
- No PDFs with a password or restricted permissions
- Up to 200 lines in one highlight. The list and the exports quote its first 2,000 characters
- No text recognition in scans
- Links and form fields inside a PDF are shown but cannot be used
- 20 shared documents and 250 MiB per account, unless the person who runs the server changed this.
  Documents that others share with you do not count
- A forgotten password cannot be reset, and an account cannot be deleted in the application
- Tested with Chromium only, the basis of Chrome and Edge. Safari and Firefox were not tested, and
  neither were real phones and tablets
