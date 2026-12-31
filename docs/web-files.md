# Web files and photos

How WitnessWork on the web picks photos, downloads exports and reads imports
(ADR 0037 §1, §5, §8). The code is in [`src/lib/files/`](../src/lib/files/).
Nothing here uploads a file: the browser reads the bytes it picks and the app
works on them in the page.

## Picking

- **One input, made on demand.** [`pickFiles.ts`](../src/lib/files/pickFiles.ts)
  makes an `<input type="file">` for each pick, resolves on `change` or `cancel`
  (closing the chooser returns nothing, not an error), and removes it. The
  photo library and the camera pick through it (`pickWebImages`); other pickers
  use `expo-document-picker`, which opens the same native file chooser.
- **Phones get the camera.** `pickWebImages(options, 'camera')` sets `capture`.
  The rich text toolbar hides Take Photo where the device has no touch.
- **Picked files keep their `File`.** The asset has a `file`; a `file://` or
  `icloud://` URI never reaches an `<img>`. [`readPicked.ts`](../src/lib/files/readPicked.ts)
  reads text with `File.text()` on the web and `FileSystem` elsewhere.

## Photos

- **Downscaled in the browser** ([`webImages.ts`](../src/lib/files/webImages.ts)):
  decode with an `<img>`, draw into a canvas, `toBlob('image/jpeg')`, using the
  presets in [`src/lib/photoEncoding.ts`](../src/lib/photoEncoding.ts):
  `NOTE_PHOTO` (2048 px, quality 0.8), `NOTE_PHOTO_OPTIMIZED` (1280 px,
  quality 0.6), `AVATAR_PHOTO` (1024 px, quality 0.85), and
  `AVATAR_PHOTO_OPTIMIZED` (768 px, quality 0.7). Images over 120 megapixels or
  50 MiB and files that aren't images are refused with
  `photoPicker_unsupported` / `photoPicker_tooLarge`.
- **Note and avatar photos sync.** `syncedNotePhotos` and `syncedAvatarPhotos`
  (`src/lib/platformCapabilities.ts`) are both on for the web, so the note
  photo button and the avatar picker's Choose Photo (contacts and profile)
  show there, and the Cloud Sync photo pass moves note, contact and profile
  photos (`photosTravel()`, `avatarPhotosTravel()` in `iCloudSync.ts`).
- **Avatars live in the photo store too** (see "Avatar photos in the browser"
  below). An avatar from a phone shows initials until its bytes download. The
  record keeps its reference and revision meanwhile, so editing the contact on
  the web publishes the phone's photo reference unchanged.
- **Never a reference to nothing.** If an avatar's value is a `data:` or `blob:`
  URL (a photo the photo pass can't upload), the web's sync payload carries no
  photo for it (`sanitizeContactAvatar`, `sanitizeProfileAvatar`) rather than a
  reference no phone can fetch.
- **Limited-photo-library UI** is hidden on the web; there is no such state.

### Note photos in the browser

[`webPhotoStore.ts`](../src/lib/files/webPhotoStore.ts) is the web's
`note-images/` folder: the IndexedDB database `witnesswork-photos`, apart from
the stores (`docs/web-storage.md`).

- **Bytes and their facts apart.** `photos` holds each photo's bytes (an
  `ArrayBuffer`, keyed by the photo's id) and `meta` holds `{ savedAt, size,
type }`. Bytes, not a `Blob`: WebKit refuses a `Blob` in IndexedDB in a
  private or ephemeral session.
- **Listed at once, read when shown.** The first use reads `meta` only, so the
  page knows which photos it holds, their sizes and their times without loading
  any. A photo's bytes are read the first time something asks for it (a note on
  screen, the editor, the photo pass uploading it) and stay in memory for that
  page load behind one object URL.
- **While it loads,** a note shows an empty frame (`useNoteImagePending`), then
  the photo. A photo the browser doesn't hold shows "This photo isn't on this
  device." until the photo pass downloads it.
- **Saved as it's added.** `putWebPhoto` keeps the photo in memory and writes it
  in a transaction of its own. A write that fails (no room, a disk error) is
  told to the User once through `WebStorageNotices`, the same toasts as the
  stores; the photo stays for that page load and still uploads.
- **Without IndexedDB** (a private window that refuses it) photos live in memory
  for the page load, as the stores do.
- **The photo pass** reaches it through `webPhotoFiles`
  ([`photoFiles.ts`](../src/lib/syncTransport/server/photoFiles.ts)): a note
  photo's "path" on the web is `webphoto:<id>` (`noteImageFilePath`), and
  `webPhotoModifiedAt` answers what `FileSystem.getInfoAsync` answers on a
  phone. Uploads, downloads, deletes of replaced photos, and the unused-photo
  sweep (`useNoteImageCleanup`) then run as on a phone.
- **One tab writes,** as with the stores: a tab that isn't the active one, or
  that was taken over, stops writing photos (`stopWriting`).
- **A wipe takes them.** `clearAllWebData()` clears the photo database after
  the stores, so signing out, a revoked session and signing in as another
  account leave no photo behind.
- **Buddies' shared Plan photos** use the same store on the web
  (`sharedPhotoFiles.ts`).

### Pasting and dropping images into a note

The note editor takes image files on the web (`takesImageFiles` in the editor's
setup; phones are unchanged).

- **Paste and drop are one path.** `RichTextEditorDom` hands the files to its
  host as object URLs (`onImageFiles`), and `RichTextEditor` saves each one with
  `saveNoteImage`, as the photo button does, then inserts it at the cursor (a
  drop moves the cursor to where it landed first).
- **What counts as an image paste**
  ([`pastedImages.ts`](../src/components/richText/editor/pastedImages.ts)):
  every file on the clipboard is an image, and its HTML, if any, has no text.
  That takes a screenshot, an image copied from a page (the page's `<img>` and
  a copy of the image) and image files from a file manager (which add their
  names as plain text). Text copied from a spreadsheet or a document arrives
  with a picture of itself; that pastes as text.
- **The same limits as a picked photo:** at most 50 MiB and 120 megapixels,
  re-encoded as a JPEG at quality 0.8 and at most 2048 px on its long side,
  10 photos a note. Nothing is ever stored in the note but
  `{ id, width, height, scale }`.
- **Remote images are dropped, never fetched.** The note's schema parses only
  `img[data-note-image]` and ProseMirror parses pasted HTML in a document that
  loads nothing, so an `<img src="https://…">` in pasted content leaves no
  trace and makes no request. The web's `connect-src` wouldn't allow fetching
  it either.
- **Failures are toasts** (`toast.error`): a file the browser can't decode
  (`photoPicker_unsupported`), one too large (`photoPicker_tooLarge`), the
  eleventh photo (`richText_photoLimit`), and a note that can't hold photos,
  such as a visit note in data protection mode (`richText_photosNotAllowed`).
  A dropped file that isn't an image is refused the same way, and never opens
  in the tab.

### Avatar photos in the browser

Contact and profile photos use the same `webPhotoStore`, under ids that start
with `avatars/`. `avatarDirectory()` ([`avatarPhotoFiles.ts`](../src/lib/avatarPhotoFiles.ts))
is `webphoto:avatars/` on the web and the documents folder on a phone, so an
avatar's value has the same file names on both (`profile-avatar-picked-<rev>.jpg`,
`contact-<id>-avatar-synced-<rev>.jpg`) and the avatar passes in
`imageSources.ts` and `iCloudSync.ts` run unchanged.

- **Chosen in the browser:** the crop is drawn in a canvas and saved to the
  store at the picker's path (`cropAndSaveImage`), and the avatar's value is
  that `webphoto:` path. The publish uploads it as a phone does.
- **From a phone:** the photo pass downloads it to `…-synced-<rev>.jpg` and
  points the avatar at it (`applyDownloadedAvatars`).
- **Shown through an object URL:** `useAvatarImageUri` resolves a `webphoto:`
  value to the store's object URL and re-renders when the bytes load. `Avatar`,
  the contact photo viewer and editor, and map pins use it.
- **Cleanup** (`useLocalAvatarCleanup`, `deleteAvatarFiles`) deletes replaced
  and erased avatars from the store, as on a phone. The note photo sweep lists
  only note photo ids, so it never takes an avatar.

## Exporting

[`exportFile`](../src/lib/files/exportFile.ts) is the one call for reports,
backups, CSV, contacts and pets: `prepareExport(file)` then `deliverExport`.

- **`purpose: 'save'`** (backups, CSV, reports) always downloads: a Blob behind a
  hidden `<a download>`.
- **`purpose: 'send'`** (a contact, a pet picture) uses `navigator.share({ files })`
  on touch devices when `canShare` accepts the file, and downloads otherwise or
  when the share is refused. Closing the share sheet downloads nothing.
- **Text shares** (`Share.share`) use `navigator.share` on touch devices and copy
  to the clipboard elsewhere, with the "Copied!" toast
  ([`src/vendor/web/share.ts`](../src/vendor/web/share.ts)).
- **File names** are made safe by [`fileNames.ts`](../src/lib/files/fileNames.ts)
  and each export names its own MIME type (`.witnesswork` is
  `application/witnesswork+json`).
- **No `expo-file-system` path call runs on the web.**
- **Backups on the web:** signed-in web users have their account key
  (`modules/buddies-keychain/index.web.ts`) and can create either
  account-key-locked or password-locked backups; password-only applies only
  when signed out.

## Importing

Backup, JSON, CSV and `.witnesswork` imports read the picked `File`.

### MyTime

`readMytimeDb.web.ts` reads a `.mytimedb` with [sql.js](https://github.com/sql-js/sql.js)
(`readMytimeSqlite.ts`) in memory, then hands the rows to the shared
`readMytimeTables.ts`.

- **Loaded on demand.** sql.js is its own chunk, fetched when an import starts.
- **Wasm from our origin.** `scripts/web.mjs` copies `sql-wasm-browser.wasm` into
  `public/` (git-ignored), and it is fetched from `/sql-wasm-browser.wasm`. The
  CSP's `connect-src 'self'` and `'wasm-unsafe-eval'` cover it. No
  `SharedArrayBuffer`, COOP/COEP or worker.
- **25 MiB cap**, checked before the bytes are read. The database opens
  `PRAGMA query_only`, and a file that isn't a MyTime database is refused before
  sql.js runs.
