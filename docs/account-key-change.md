# Changing the account key

The wire contract and device flow for Change Account Key, between the app (`src/lib/serverAccount`, `src/app/account/keyChange`) and ww-api (`services/api/src/accounts`). The decisions are [ADR 0039](./adr/0039-change-the-account-key.md). Sessions, envelopes and error codes are in [accounts-protocol.md](./accounts-protocol.md); passkey wraps and the web step-up are in [passkeys-protocol.md](./passkeys-protocol.md); Cloud Sync photos are in [cloud-sync-photos.md](./cloud-sync-photos.md).

A key change keeps the `accountId`. It replaces `account_pub` and raises the account's `keyEpoch`. Supporter links, the activity log, Cloud Sync and backup slots, inbox links and session records stay on the same account.

## Keys

`K1` is the account key before the change, `K2` after. Every key below comes from them as in [accounts-protocol.md](./accounts-protocol.md#keys): `HKDF-SHA256(accountKey, "", label, 32)`.

| Value           | What it is                                                                     |
| --------------- | ------------------------------------------------------------------------------ |
| `accountPub`    | K1's signing public key                                                        |
| `newAccountPub` | K2's signing public key                                                        |
| `keyEpoch`      | `accounts.key_epoch`: `0` for a new account, raised by one on each change      |
| History key     | `HKDF-SHA256(K, "", "ww-account/v1/key-history", 32)`, for the current key `K` |

## Server

### `POST /accounts/v1/account/rekey`

**Bearer** with a live session, **Step-up** on the web, **and** signed by K1 (op `account/rekey`), **and** signed by K2:

```json
{
  "payload": "<b64u JSON>",
  "signature": "<b64u, K1>",
  "newSignature": "<b64u, K2>"
}
```

- `signature` covers `UTF-8("ww-account/v1\naccount/rekey\n")` followed by the payload bytes, as every self-signed op.
- `newSignature` covers `UTF-8("ww-account/v1\naccount/rekey/new\n")` followed by the same payload bytes, under the key for `newAccountPub`. Nobody can move an account to a key they don't hold.

| Payload field   | What it is                                                                                                                                                                                                 |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `accountPub`    | K1's; must be the token's account's current key. A key this account already retired is 409 `conflict` with `keyEpoch`; another account's is `forbidden`                                                    |
| `newAccountPub` | K2's; the same as `accountPub` is `bad_request`; any account's key or a retired key is `conflict`                                                                                                          |
| `keyEpoch`      | The epoch the device read; the swap happens only while it's still the account's                                                                                                                            |
| `ts`, `nonce`   | As every envelope; each envelope works once (409 `replay`)                                                                                                                                                 |
| `device`?       | The caller's label re-sealed under K2 (AAD `"ww-account/v1/device\n" + newAccountPub`)                                                                                                                     |
| `history`       | The new [key history](#the-key-history-blob) blob, sealed under K2's history key; at most 65,536 characters                                                                                                |
| `passkeyWrap`?  | `{ credentialId, wrapId, wrap }`: a wrap of K2 for the new epoch, from the passkey of the session's step-up; another credential, or none (a phone session normally has no step-up passkey), is `not_found` |

Response 200: `{ ok, keyEpoch, accessToken, accessExpiresAt }`, where `keyEpoch` is the new epoch and the access token carries it. The refresh token is unchanged; its next refresh carries the new epoch too.

**Who may** (ADR 0039 §2):

- An attested phone session (`ios`, `android`, or the `dev` bypass) may, at any age. The phone checks Face ID (or the device passcode where Face ID isn't set up) first; the server can't see that.
- A web session may when it opened at least **24 hours** ago **and** passed a [step-up](./passkeys-protocol.md#step-up-on-the-web) in the last 5 minutes. Younger is 403 `session_too_new`; no step-up is 403 `step_up_required`. Both are checked before the envelope is read.
- A suspended account may: the key protects only the User's own data, and suspension stays on the `accountId`.

**One D1 batch**, all or nothing:

1. `account_pub = newAccountPub`, `key_epoch = key_epoch + 1`, `key_changed_at = now`, only where the account's `account_pub` and `key_epoch` still match the payload. No match is 409 `conflict` with the account's current `keyEpoch`.
2. K1's public key goes on the retired list, with the account and the old epoch.
3. Every other session of the account still live ends (reason `key_changed`). One already signed out keeps its reason.
4. The caller's session takes the new epoch, and `device` when sent.
5. Every passkey wrap of the account is deleted. `passkeyWrap`, when sent, is stored for the new epoch.
6. The key history blob is stored for the new epoch.
7. Activity: `account.key_changed` for the caller's session, and `session.revoked` for each session it ended, with the caller as actor.

After the batch, every Cloud Sync socket of the account closes with `4005 "key_changed"`. The caller reconnects with its new token.

**A lost answer.** The device doesn't resend the envelope. It refreshes its session and reads `GET /account`: `newAccountPub` means the change committed; `accountPub` means it didn't, and the device sends a new envelope (fresh `ts` and `nonce`, and on the web a fresh step-up). A device that sees 401 `key_changed` from the rekey itself does the same: another request of its own session committed first. A session the change ended can't refresh, so a device that lost the race never sees the account under its own K2.

**Limits:** 3 changes per account a rolling day, 10 a rolling 30 days; Buddies register edge tier.

### Retired keys

- Opening a session (`POST /sessions`, every method: attested, passkey ticket, approval ticket, recovery ticket, web recovery), legacy `account/register`, and web sign-up with a retired key are 403 `key_retired`, with `changedAt` (epoch ms). A retired key never creates an account.
- A retired key is retired for good.
- Any other self-signed op with a retired key is `unknown_account`, as today.
- **Opening into a known account.** `POST /sessions` takes an optional `accountId` in its signed payload: the session opens only if `accountPub` is that account's current key, else 404 `unknown_account`, and it never creates an account. A device that knows its account always sends it: when it rejoins, and when it resolves a change record.

### The key epoch on tokens

- Access tokens carry `kep`, the session's key epoch when issued. A token without one counts as `0`.
- Routes that change re-sealed data, passkeys or the key need a live session: `sync/put`, `sync/delete`, `sync/photos/put`, `sync/photos/delete`, `backup/put`, `backup/delete`, adding, wrapping and removing a passkey, and `account/rekey`. Every route that reads the live session also compares `kep` with the session's `key_epoch`: lower is 401 `unauthorized` with `reason: "key_changed"`, and the app refreshes.
- Other routes rely on the access token's 15-minute life, as after any sign-out ([ADR 0027](./adr/0027-account-sessions-attest-once-then-bearer-tokens.md)).

### Re-sealing another device's slot

A `sync/put` with `x-ww-reseal: 1` keeps the slot's recorded session and platform, so a signed-out device's slot is still swept on its own schedule and the put doesn't count as the caller's write. It keeps the slot's `updatedAt` too. It's allowed only within 7 days of the account's last key change (`forbidden` otherwise); it needs a strong, quoted-ETag `If-Match` (`bad_request` without one), so it never writes over a newer put; a slot that doesn't exist is 412, and any other header value is `bad_request`.

### Reading the key history: `GET /accounts/v1/account/key-history`

Bearer with a live session → `{ ok, keyEpoch, history }`: the blob stored with the last change, or `null` for an account whose key never changed. Not logged.

`GET /accounts/v1/account` adds `keyEpoch`.

### Supporter links (ADR 0039 §9)

In the same batch, every RevenueCat customer linked to the account is unlinked from every **other** account that first linked it later than this account did. Unless another account still links it from earlier, it's also locked for 90 days: an account not already linked to it can't link it (409 `conflict`, `reason: "customer_locked"`); the lock follows RevenueCat's original app user id, so an alias can't get around it. The account's own links, and older links of other accounts, stay. A link made at the same moment as the changing account's counts as older. Any account still linked to the customer may relink it. Customers are matched by their original app user id, anonymous ones included, as well as the id sent.

### Older app versions (ADR 0039 §10)

`GET /sessions` already lists each session's `appVersion`. Before committing, the app warns when another of the account's sessions runs a version before 1.47.0, which shows an error after a change instead of asking to sign back in; `minAppVersion` rises one release after this ships.

### Codes

| Status | Code / value                        | When                                                                                                             |
| ------ | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 403    | `session_too_new`                   | A web session less than 24 hours old asks to change the key                                                      |
| 403    | `key_retired`                       | A session open (or sign-up, or `account/register`) with a retired key                                            |
| 401    | `reason: "key_changed"`             | A token from before the change, on a route that needs a live session                                             |
| 401    | `reason: "replaced"` or `"revoked"` | The caller's own session ended during `account/rekey`; nothing changed, so the device checks before trying again |
| 409    | `reason: "customer_locked"`         | Linking a RevenueCat customer locked to another account by a key change                                          |
| Close  | `4005 "key_changed"`                | Every Cloud Sync socket of the account, after a change                                                           |

Activity adds `account.key_changed` (`session`: the session that changed it). Clients skip kinds they don't know.

## The key history blob

A JSON document the devices seal and the server stores without reading. It lets a device open what K1 sealed after K1 is gone: old "My Account" backup files, and any slot or photo the change didn't reach.

```json
{
  "v": 1,
  "entries": [
    {
      "keyEpoch": 0,
      "retiredAt": 1767225600000,
      "accountPub": "<K1's>",
      "backup": "<b64u HKDF(K1, 'ww-account/v1/backup')>",
      "backupFile": "<b64u HKDF(K1, 'ww-account/v1/backup-file')>",
      "sync": "<b64u HKDF(K1, 'ww-account/v1/sync')>",
      "syncPhoto": "<b64u HKDF(K1, 'ww-account/v1/sync-photo')>",
      "syncPhotoName": "<b64u HKDF(K1, 'ww-account/v1/sync-photo-name')>",
      "device": "<b64u HKDF(K1, 'ww-account/v1/device')>"
    }
  ]
}
```

- Sealed as `b64u(0x01 ‖ nonce[24] ‖ XChaCha20-Poly1305(historyKey(K2), nonce, UTF-8(JSON), aad))`, with `aad = UTF-8("ww-account/v1/key-history\n" + accountId + "\n" + newKeyEpoch)`.
- **Derived keys only**, never an older account key. Each change opens the stored history with K1's history key, appends K1's entry, and seals the whole under K2's. Newest entry last.
- Entries are never dropped. When the blob would pass 65,536 characters, the oldest entries keep only `keyEpoch`, `retiredAt` and `backupFile`, so old "My Account" files always open.
- A device caches the opened history in device-local storage and refreshes it after a change or a rejoin.
- **Opening a locked backup file:** try the current key's file key, then each entry's `backupFile`, newest first. **Opening a slot:** the same with `backup` or `sync`. **Finding a photo:** a reference whose name under the current name key isn't on the server is looked up under each entry's `syncPhotoName`, and opened with its `syncPhoto`. **Labels:** `device`, with the entry's `accountPub` in the AAD.

## The device flow

Ordered, and resumable after a crash at any step (ADR 0039 §4). The device keeps a **change record** in this-device-only secret storage (`modules/device-secrets` on iOS and Android, the sealed IndexedDB store on the web), never synced or backed up:

```ts
type KeyChangeRecord = {
  v: 1
  accountId: string
  oldKey: string // K1, b64u
  newKey: string // K2, b64u
  oldKeyEpoch: number
  stage:
    | 'pending'
    | 'confirmed'
    | 'committed'
    | 'stored'
    | 'resealed'
    | 'buddies-reset'
    | 'spaces-migrated'
  startedAt: number
  reseal?: { syncSlots: string[]; photos: string[]; backupSlots: string[] } // done ids; photos: only those left as they are
}
```

| #   | Step                                                                                                                                                                                                                                                                                                                                                  | After a crash here                                                                      |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 0   | Online; `GET /account` (with `keyEpoch`); `GET /account/key-history`, opened with K1's history key; Cloud Sync pulls and merges, and pushes what's pending; a backup is made when backup is on; Buddies' old inbox is linked to the account with K1 if it isn't yet                                                                                   | Nothing changed                                                                         |
| 1   | Create K2; store the record as `pending`                                                                                                                                                                                                                                                                                                              | Nothing changed on the server: offer to continue (back to 2) or discard K2              |
| 2   | Show K2's recovery key; "I've saved it" moves to `confirmed`. Leaving discards the record                                                                                                                                                                                                                                                             | As 1                                                                                    |
| 3   | On the web, a step-up right after "I've saved it", in the step-up sheet; its PRF output makes `passkeyWrap`. Then `account/rekey`; the answer moves to `committed`                                                                                                                                                                                    | Resolved at launch (below)                                                              |
| 4   | Store K2 as **the** account key (iCloud Keychain, Block Store, or the browser), point the cached account at `newAccountPub` with the same `accountId`, and keep the session; `stored`                                                                                                                                                                 | Store K2 again                                                                          |
| 5   | Re-seal every Cloud Sync slot, every Cloud Sync record change (`POST /accounts/v1/sync/changes/reseal`), every Cloud Sync photo and every backup slot under K2, other devices' too; record each one done; `resealed`                                                                                                                                  | Go on from the record's lists                                                           |
| 6   | Reset Buddies with [reconnect invites](./buddies-protocol.md#reconnect-invites) ([ADR 0039 §5](./adr/0039-change-the-account-key.md#5-buddies-reset-with-reconnect-invites)), using the old inbox's keys from K1 and a new inbox from K2; `buddies-reset` once the old inbox is deleted, naming the new one as its successor, and the invites are out | Go on; each part is idempotent; a `conflict` or `suspended` on the successor stops here |
| 7   | Migrate Shared Spaces (`spaces-migrate`, `src/app/account/keyChange/spacesMigrate.ts`): rotate the caller's membership on Shared Cars and Territories spaces from K1's derived identity to K2's via `POST /spaces/v1/member/rotate`; `spaces-migrated`                                                                                                | Go on; each space rotation is idempotent                                                |
| 8   | Delete the record, and with it K1                                                                                                                                                                                                                                                                                                                     | —                                                                                       |

- **Buddies (steps 0 and 6)** links the old inbox to the account in step 0, while K1 is still its key, so no one else with K1 can link it to their account and name a successor for it. After the change, the relay names a successor only for an inbox linked to the account under its current key, so a buddy's check that an invite leads to the old inbox's successor holds against anyone who kept K1, provided the old inbox was the account's before step 0. If someone holding K1 had already linked an inbox from before accounts to their own account, they can name its successor at any time; step 0 only detects it. Step 0 ends only on a definite answer (offline, a `500`, `rate_limited` or `disabled` stop the change from starting). Step 6 always ends: when the relay won't record the successor (`forbidden`, `conflict` after linking the new inbox again, `suspended` for 7 days, or an old inbox gone without one), it deletes the old inbox without one, sends no invites, and leaves every buddy at once (`buddy_reconnect_skipped`). Step 6 invites every buddy at once (the new inbox holds up to 50 open invites, `BUDDIES_LIMITS.openInvites`, and has no slots yet) and seals each old slot right after its invite (`slot/seal`), which ends K1's writes to that buddy. If the slot is already sealed, or the invite keeps failing, it's sealed anyway and that buddy gets no invite (`buddy_reconnect_not_sent`): someone holding K1 can deny a reconnect, not impersonate the User, and they can pair again by hand. Buddies' apps end the pairing too (see the protocol), for a device that stops before sealing. Step 6 keeps its own progress, with each old pairing's keys, in this-device-only secret storage, so it leaves buddies as they reconnect (within a day) after K1 is gone. It goes on after every Buddies sync, at launch, on returning to the app, and when the next buddy is due, whether or not Buddies is running, and Delete Buddies leaves them all at once. From `stored` until the step has saved the old inbox's pairings, Buddies syncs wait, so they don't let go of the old inbox's buddies first. Delete Buddies, signing out of Buddies, and replacing the account key wait until `buddies-reset`, before deleting anything (backups and Cloud Sync included), and say so: the relay records the new inbox as the successor only while it exists (`409 conflict` otherwise). After the change, the relay answers owner-signed requests on an inbox the old key linked with 401 `key_changed` for good, the iOS extension's fetch included; re-linking doesn't lift it, and the device holding K2 reaches the old inbox only with bearer owner ops. The app's own relay calls are bearer, so only its iOS extension gets it; the app then drops that inbox's Buddies data and never registers or signs for it again, then starts the new key's inbox or, holding the old key, is signed out ([After an account key change](./buddies-protocol.md#authentication-sessions)).
- **A browser checks first,** before step 0: that it has Web Locks, that its session opened at least 24 hours ago (its own entry in `GET /sessions`) and that the account has a passkey for the RP ID the page's origin pairs with (the step-up challenge's `allowCredentials`; `GET /passkeys` counts other sites' too). Otherwise it says so, with when it may, before any new key is made or shown, since step 3 would be refused. The change record lives in the sealed IndexedDB store beside the account key ([web-storage.md](./web-storage.md#the-account-at-rest)); closing or reloading the tab is a crash, resolved when WitnessWork opens again. A browser's tabs carry a change on one at a time (the Web Lock `ww-account-key-change`), and its other tabs reload onto the new key once the change is done. The other steps run as on phones, Buddies' too: Buddies runs in the browser, and what it keeps through the change is sealed in the same store (`modules/device-secrets`' web build).
- **A browser's step-up** is the [step-up sheet](./passkeys-protocol.md#step-up-on-the-web), always with the passkey: it asks for the challenge as it opens and runs the passkey prompt from its own Continue with Passkey, since Safari opens one only from a recent tap, and the change's own checks (the record, the Web Lock, the account) can take longer than that on a slow connection. The progress screen says why it asks for that tap. The wrap is made only when the credential the server verified is the one whose assertion gave the PRF output. A failure the server names (rate limited, unavailable, update required) is the server's; offline is offline; anything else, the browser's prompt failing included, is a step-up that didn't pass.
- **Add a Passkey after a change** (the done screen, when no passkey unlocks with the new key) starts on the change's step-up for 4 minutes after it, timed on the page's clock and the wall clock both (the page's stands still while the computer sleeps), from the User's own tap. Past that it asks the sheet for a step-up of its own (`add_passkey`). Either way the create follows the web's create rules ([passkeys-protocol.md](./passkeys-protocol.md#step-up-on-the-web)): a second tap when a passkey get used the first or the first is more than 3 seconds old, and a prompt capped to the time the window has left.
- **The record wins at launch.** A record at `confirmed` or later is resolved before the session layer uses the stored key, and before any `key_retired` handling. With a live session in the record's account, `GET /account` decides: `newAccountPub` means committed, `accountPub` means not committed (back to step 3), anything else means another device won. Without one, opening a session with K2 and the record's `accountId` decides: it opens when the change committed; `unknown_account` means it didn't, and then K1's `key_retired` means another device changed the key, while K1 opening means back to step 3. These sessions open apart from the device's own and close again. From `committed` on, K2 is the device's key whatever the platform store still holds. Only a missing connection leaves the record unresolved (and says to connect); any other failure says to try again later.
- **The record belongs to its account.** While a record exists, the device doesn't switch to another key: Use a Recovery Key and Sign In with QR Code say the change must be continued or discarded first (or, from `committed` on, that it's still finishing), and change nothing. A device found on another account anyway (iCloud Keychain brought another key) resolves the record only in the record's account, never through its current session: a `pending` record, or a `confirmed` one that didn't commit, is deleted, since its K2 never became a key; one that committed is kept and finishes, since its K2 is that account's only key. Known gap: that finish runs the same steps as on its own account, so step 4 stores K2 over the other account's key and moves the device back to the record's account. It's reachable only from a state an earlier build left (switching accounts with a record) or a crash right after `account/rekey`, and keeping K2 matters more than staying on the other account.
- **Two devices at once.** The epoch check lets one win. The other gets 409 `conflict`, 401 `key_changed`, or 401 and then `revoked`, at step 3. It discards its pending K2, which it never stored as current, and is told the key just changed on another device. A device whose own change hadn't committed when another device's did (left at `pending`, or `confirmed` after a cancelled step-up) loses the same way when it hears its K1 was retired: a browser deletes the record with nothing asked, since the server keeps the session that makes a change, and a phone first asks whether K2 opens a session. A record still there once the device holds another key for its account (signed back in with the new recovery key) is deleted with its K1, offline too: it can never commit.
- **Re-sealing slots and record changes:** `sync/get` → open with K1 (or a history entry) → seal with K2 → `sync/put` with `If-Match` (and `x-ww-reseal: 1` for another device's slot); a 412 re-reads. Record changes still in any slot's tail are then re-sealed via `POST /accounts/v1/sync/changes/reseal` (`src/app/account/keyChange/reseal.ts`), skipping folded changes (`404 not_found`) and stopping if the re-seal window has passed (`403 forbidden`) or changes are disabled. **Backup slots:** `backup/get` (with its `ETag`) → re-seal → `backup/put` with `If-Match`, at most one put per slot a minute; a 412 re-reads, and a slot gone since skips. A slot that doesn't open with K1 or the history is left as it is.
  - The sealed bytes move to K2 unread, so what a newer app wrote is kept. A slot already under K2 isn't put again.
  - A put refused as too soon after the slot's last (`rate_limited`: 2 s for Cloud Sync, a minute for backup) waits, then reads the slot again. A longer wait (an account's daily caps) stops the step, to resume later.
  - Cloud Sync slots stay under K1, where the history opens them, when the account can't use Cloud Sync (`supporter_required`, `disabled`) or the re-seal window has passed (`forbidden`, after which other devices' slots aren't downloaded); the step goes on. A Cloud Sync slot deleted since it was listed is skipped (its `If-Match` put answers 412, then the read 404).
  - A backup slot's put names the etag its bytes were read with, so a backup uploaded since is read again rather than rolled back, and a slot deleted since isn't made again (412, then the read 404s). A slot read without an etag isn't put: the step stops, to try again later. Backup turned off (`disabled`) leaves the rest under K1.
  - A put refused while another put of the slot is in flight (`rate_limited`, up to about 2 minutes) waits a few seconds at a time and reads the slot again.
  - When the key history can't be read, a slot K1 doesn't open isn't recorded: the step stops, to try again later.
- **Re-sealing photos:** K2's name key gives each photo a new name, so `photos/put` the new blob, then `photos/delete` the old name. The payloads' references are filenames, which don't change. A photo refused with `storage_full`, the photo-count `limit`, or `rate_limited` stays under K1, where the history still opens it, and is retried on later launches; it doesn't hold up steps 6 and 7.
  - A listed photo whose meta opens with K1 or a history entry, and whose filename hashes to its name under that entry's name key, is downloaded, opened, and sealed again under K2's photo key for K2's name. The old name is deleted only once the new one is live (`existed: true` counts). A photo whose meta opens with K2 is already done.
  - The listing is the photos' progress: a photo already under K2 is skipped without a download, and one whose new name is already listed (a try that stopped before the delete) only has its old name deleted. So the record lists only photos left as they are for good (damaged), not every photo moved, which keeps the secret-storage record small.
  - One that doesn't fit by the listing's usage isn't downloaded, nor, for the rest of the launch, one the server refused with `storage_full`. `storage_full` or `conflict` leaves that photo and goes on with the rest; `limit`, `rate_limited`, `no_slot`, `photos_disabled`, or any other failure leaves the rest. A meta no key opens is left as it is; when the history can't be read, it waits for a later try.
  - Photos left under an older key are noted on the device (the account's id, in device-local storage, no key). Once a launch, with a session open and no change under way, the device moves them again with the history's photo keys (K1 is gone by then), and clears the note when none is left. An account that isn't a Supporter (`supporter_required`) can't put photos: the change notes nothing, and an earlier note waits for the account to be one.
  - Until then, Cloud Sync reads them under the old names: a photo the listing shows under a history entry's name opens with that entry's photo key, a reference not under its current name is looked up under each entry's name (and under the current name when listed under an old one since moved), and deleting a photo deletes every name the keys give it. Uploads always use K2's name. When both names are listed mid-move, the K2 copy is the one.

## Other devices

- **Signed out.** Every other live session ends. Their next refresh is 401 `key_changed`, and reopening with K1 is `key_retired`. A session signed out before the change still reads `revoked`: a browser wipes then, so a lost browser signed out first is erased when it next connects.
- **On `key_retired`** a device stops Cloud Sync, backup and Buddies, keeps its local data, and reads the stored key again. A browser never reopens a session by itself: its refresh refused as `key_changed` is how it learns ([passkeys-protocol.md](./passkeys-protocol.md#signed-out-by-the-server)). If its public key is the account's current one (an Apple device that received K2 through iCloud Keychain), it opens a session with it and rejoins. Otherwise it forgets the key on this device only: on Android and the web it deletes the stored key only when its public key is the retired one, and on iOS it never deletes the synchronizable item. It then shows that the key changed and how to sign back in: a passkey (one that was used for the change, or since used on a device holding K2), a QR code from a signed-in device, or the new recovery key. It never opens a new account.
- **Rejoining the same account.** A device that signs back in and finds the same `accountId` keeps its Cloud Sync bookkeeping and backup slot id (no Merge or Replace prompt, no Cloud Sync leave, and no offer to restore a backup), resets only Buddies' local data, and pushes its offline edits through the normal merge. Cloud Sync's slots and photos are read again then: what this device opened, or couldn't open, under the retired key isn't reused. It remembers the last `accountId` in device-local storage for this.
- **A retired recovery key** is refused when it's entered: Use a Recovery Key opens the key's session before anything changes, and `key_retired` says when the key was replaced and to use the new recovery key.
- **Apple devices on the same Apple Account** receive K2 through iCloud Keychain, notice the key changed, and rejoin the same account without asking (ADR 0039 §8).
- **Passkeys** keep signing in. Each one saves a new wrap the next time it's used on a device holding K2 (ADR 0039 §7).

## Analytics

`account_key_change_started`, `account_key_change_completed`, `account_key_change_resumed` and `account_key_change_failed`, documented in [analytics.md](./analytics.md) with the flow. No keys, ids or device names.
