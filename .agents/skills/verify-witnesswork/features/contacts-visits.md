# Contacts and visits

Users keep the people they meet as contacts, log each conversation as a visit, mark Bible studies, and set follow-ups that surface on Home when they're due or overdue.

## Sub-features

- `contacts-list` shows the Contacts tab with search and the All / Stale / This month / This week chips, plus a List/Map toggle.
- `contacts-chips-reorder` reorders the last-visit chips and Saved View chips: touch a chip, pause briefly, then drag it. A quick swipe scrolls the row, and holding a Saved View chip still opens its menu (Rename…, Delete View). All stays first.
- `contacts-map-filters` applies the list's filters, chips and Saved Views to the Map, whose floating header shows the same chips once the map has pins.
- `contacts-create` lets the user create a contact from "Add Contact" (Name is required). Saving offers to log the first visit, with Skip.
- `contacts-details` shows Contact Details: identity (star, the Edit pencil `contact-details-edit`, More actions), a visit card under the name (the follow-up as "Up next" with Edit Follow-Up, "Missed" with Reschedule and a dismiss X, or "No follow-up planned" with Plan Follow-Up; then "Log Visit" `contact-visit-log` and "Not at Home" `contact-visit-not-at-home`), address actions (Call, Text, Email, Navigate) and Visit History. Once the card scrolls away, a Log Visit bar (`contact-floating-log-visit`) docks at the bottom.
- `visits-create` logs a conversation from Contact Details ("Log Visit" under the name) or Quick Action. "Not at Home" beside it logs one right away with an Undo toast (`undo-toast`, `undo-toast-undo`), like Log Visit, then shows a check and stays disabled while a not-at-home from today exists; data protection mode hides it.
- `visits-follow-up` sets a follow-up date, which shows on Home as approaching or overdue.
- `visits-details` opens a visit read-only in a sheet ("Conversation" or "Not at Home") as three cards, styled like Contact Details' visit card. The contact card (`visit-details-contact`) opens Contact Details and has Call, Text and Navigate tiles. The follow-up card (`visit-details-follow-up`) has an uppercase caption, a chip, the date and the topic: UP NEXT with Edit Follow-Up, or MISSED in amber with Reschedule and an X that dismisses. While a follow-up is open it has Log Visit, in the contact's color, and Not at Home (`visit-details-log-visit`, `visit-details-not-at-home`; Not at Home logs with an Undo toast, `source: visit_details`). A kept follow-up says FOLLOWED UP and links to the visit that kept it. One answered by a Not at Home says "Tried … · no one home" with Reschedule. A dismissed one says FOLLOW-UP DISMISSED with "Plan it again". With no follow-up, the card links to the next visit (WENT BACK), or on the latest one says "No follow-up planned" with Plan Follow-Up. The visit card (`visit-details-visit`) shows the outcome and how long ago, the date and time, the note and the fields. The pencil (`details-header-edit`) edits over the sheet; ••• has Reschedule Follow-Up, Copy Note / Topic, Dismiss Follow-Up and Delete. With Buddies on, invited buddies, their answers and a dashed + to invite sit inside the open follow-up (hidden in data protection mode).
- `contacts-deep-link` opens `witnesswork://contact/<id>` and `witnesswork://contact/<id>/<visitId>` (highlighted visit).
- `contacts-import` imports a shared contact from a share link or a `.witnesswork` file after an "Import Contact?" prompt. A contact that already exists offers Keep Existing or Replace. A malformed share shows "Invalid Link" or "Invalid File" and writes nothing.

## How to get to it (user POV)

- The Contacts tab → "Add Contact" (top-right).
- Contacts tab → a contact row → Contact Details.
- Quick Action → "Add Contact".
- The share link `https://ww-proxy.leviwilkerson.com/c#…`, `https://witnesswork.app/contacts#…` or `witnesswork://import-contact/<payload>` imports a shared contact.
- A `.witnesswork` file opened from Files, Messages or AirDrop, or picked in Settings → More → Import Contact, imports one too.
- Contact Details → More actions → "Share…" shares a contact; "Share as File" appears only when the contact is too large for a link.
- Visit Details opens from a timeline card on Contact Details, the visit card's "Last conversation" line (`contact-visit-last-conversation`, shown only when that visit's row is below the fold), a person on Home's conversations card, a follow-up reminder (tray or system notification), a buddy's reply to a follow-up in the bell, and an outgoing follow-up on a buddy's page. `witnesswork://visit/<visitId>` opens it too.

## Driving it with ww-verify

Preconditions:

- Create: `wwv seed onboarded` (empty list, "No contacts yet").
- Details and visits: `wwv seed pioneer`. It has eight contacts, including `verify-contact-0` "Ada Reyes", `verify-contact-1` "Bruno Okafor" (overdue follow-up) and `verify-contact-2` "Chen Wei" (upcoming follow-up).

Steps:

- **Create.** Run these in order:
  - `wwv ad press 'label="Contacts"' --settle`
  - `wwv ad press 'label="Add Contact"' --settle`
  - `wwv ad press 'label="Name"' --settle`
  - `wwv ad type "Maestro Verify"`
  - `wwv ad press 'label="Save"' --settle`
  - `wwv ad press 'label="Skip"' --settle`

  The list shows "Maestro Verify".

- **Phone contacts.** With the phoneContacts lab on and EU / GDPR mode off, tap Choose from Contacts (`choose-from-contacts`) on the empty Add Contact form. Use only fictional simulator contacts. The system picker must work without Contacts access. Cancel once, then choose a person, check the details, change the name (`phone-contact-name`) and save (`phone-contact-save`). On Android devices that share only the name, use Phone, Email and Address to choose individual values from that person before saving. Cancel one of those pickers and check that the draft stays intact. The store should contain only the edited contact. Choose the same person again to check the duplicate warning. With the lab off, or in EU / GDPR mode, only manual entry should be available.
- **Read back.** Run `wwv eval '__WW_DEV__.stores.contacts.getState().contacts.map(c => c.name)'`. It includes "Maestro Verify".
- **Details by deep link.** Run `wwv link 'witnesswork://contact/verify-contact-0'`. The route is `Contact Details` and "Ada Reyes" is visible, with Visit History showing 2.
- **Log a visit.** On Contact Details, press "Log Visit" under the name. Fill the visit, then save. Read back with `wwv eval '__WW_DEV__.stores.conversations.getState().conversations.filter(v => v.contact.id === "verify-contact-0").length'`, which returns 3.
- **Not at Home from Contact Details.** Press "Not at Home" under the name. No form opens; the Undo toast reads "Not at Home logged · Ada Reyes" and the same read-back returns one more. Pressing Undo within 5 seconds takes it back off.
- **Plan, edit or dismiss a follow-up from Contact Details.** `contact-visit-plan-follow-up` (no follow-up), `contact-visit-edit-follow-up` (Edit Follow-Up when one is ahead, Reschedule when its date passed) open the Visit Form in plan mode: only Date, Topic, buddies and Notify Me, titled "Plan Follow-Up", "Edit Follow-Up" or "Reschedule", with "Dismiss Follow-Up" (`visit-form-dismiss-follow-up`) when one exists. Save and Close both return to Contact Details. On a missed follow-up, `contact-visit-dismiss-follow-up` (the X) asks "Dismiss this follow-up?" and dismisses it. Read back `followUp` on the visit in `__WW_DEV__.stores.conversations`.
- **Follow-ups on Home.** Run `wwv ad press 'label="Home"' --settle`. Home lists Bruno Okafor as overdue and Chen Wei as upcoming.
- **Reorder chips.** On the list, run `wwv ad gesture drag 'label="This month, 6"' 'label="All, 8"' 350 800 400` (hold 350 ms, move, hold). Read back with `wwv eval '__WW_DEV__.stores.preferences.getState().stalenessChipOrder'`, which now starts with `week`. Saved View chips need views in `savedContactViews`; their order is each view's `order`. `wwv ad longpress 'label="<view name>"' 1200` opens the menu instead.
- **Filters on the map.** Set `hasCompletedMapOnboarding: true` through `__WW_DEV__.stores.preferences`, press "Map", then press "This week, 2" in the header. The cards and pins show only Ada Reyes and Bruno Okafor; "All, 8" brings back every pin.
- **Import.** Build inputs with the real builders, never by hand: in a scratch vitest file, call `buildContactShareLink` and `buildContactShareFile` (`src/features/contacts/lib/`), write the `witnesswork://import-contact/<payload>` form of the link and the file to `/tmp`, then delete the scratch file. Open the link, check "Import Contact?", press "Import", and read back `__WW_DEV__.stores.contacts` and the visits whose `contact.id` is the imported id. For a refusal, open a payload with a wrong-typed field and check "Invalid Link" plus unchanged store counts.
- **Opened file on iOS.** Copy the file into the simulator's "On My iPhone" folder (the `group.com.apple.FileProvider.LocalStorage` app group's `File Provider Storage`) and open its URL-encoded `file://` path with `xcrun simctl openurl <udid> '<url>'`. The app receives it like a file tapped in Files.
- **Files on Android.** `adb -s <serial> push` the file to `/sdcard/Download/`, press "Import Contact" in Settings → More, then drive the system picker with `adb -s <serial> shell input tap <x> <y>` from screenshots (menu → Downloads → the file). For the opened-file path, copy it into the app's cache with `adb shell run-as com.leviwilkerson.jwtimedev cp /data/local/tmp/<file> cache/` and send `adb shell am start -a android.intent.action.VIEW -t application/witnesswork+json -d file:///data/user/0/com.leviwilkerson.jwtimedev/cache/<file> com.leviwilkerson.jwtimedev`.
- **File export.** Make a contact too large for a link (for example a 7,000-character random custom field value through `__WW_DEV__.stores.contacts.getState().updateContact`), then "Share…" → "Share as File". The app writes the file to its `Library/Caches` (find it under `xcrun simctl get_app_container <udid> com.leviwilkerson.jwtimedev data`) before the share sheet opens; inspect that file.
- **Visit Details.** On Contact Details for `verify-contact-2` (Chen Wei, upcoming follow-up), scroll down and press the `visit-card-verify-visit-2-0` card. The route is `Visit Details`, and "Continue lesson 3" and Edit Follow-Up show. Press the pencil (`details-header-edit`): the form opens over the sheet with `overSheet: true`; Save or X returns to `Visit Details`. Edit Follow-Up opens the Visit Form in plan mode over it and returns there. Read back with `wwv eval` on `__WW_DEV__.stores.conversations`. For the buddies section, seed made-up buddies (see [buddies.md](./buddies.md) Gotchas); press "Invite Buddies" (the dashed + inside the follow-up), pick a name, and read back `followUp.buddies`. For the other states, add visits through `__WW_DEV__.stores.conversations.getState().addConversation` (a past follow-up for overdue; a later visit for kept; `dismissed: true`; no follow-up on the latest visit) and `wwv nav "Visit Details" '{"visitId":"…"}'`.
- **Proof.** Run `wwv shot contact-details` and `wwv errors`.
- **Scripted.** Run `wwv flow e2e/maestro/add-contact.yaml`, `visit-details.yaml`, `visit-follow-up.yaml` (Log Visit with a Follow-up, answered from Home's card until it reads "All caught up") `contacts-search.yaml` (rows carry `contact-row-<id>`, the field `contacts-search`), `contact-edit.yaml` (favorite, then rename through the header's Edit pencil, `contact-details-edit`; the name field is `contact-name-input`, since Android labels a field by its value), `contact-dismiss.yaml` (Dismiss For → 1 Week; Android names the submenu `Dismiss For  ›`, and its toast is native, so not in the tree; then Undismiss from the list's More actions → Dismissed Contacts), `contact-archive.yaml` (Archive, then Recover from Settings → More (`settings-more`) → Recover Contacts) and `visit-edit.yaml` (Visit Details → Edit → Conducted Bible Study off; the rail then reads "You talked with …").

## Gotchas

- Visit Details is a sheet, and the forms it opens stack over it, so `wwv ad snapshot -i` lists every layer (Contact Details' "Log Visit", "Not at Home" and so on). Labels that repeat across layers (like "Reschedule") can hit the wrong one; use refs, ids, or screenshot coordinates.

- "Navigate", "Call" and "Text" leave the app, opening Maps, the phone or Messages. Avoid them unless they're under test, then run `wwv up` to come back cleanly.
- The iOS keyboard often has no dismiss key, so `keyboard dismiss` may refuse. Press the next control instead.
- Map pins need coordinates. Scenario contacts are placed around the simulator's default San Francisco location.
- `busy` seeds 160 contacts for list and map performance checks. Expect slower snapshots there.
- A drag has to start on the visible part of a chip. Chips cut off at the row's edge, or scrolled away by an earlier swipe, take the gesture nowhere; scroll the row back first.
- A Saved View drag must start moving within about half a second of the touch; a longer still hold opens the chip's menu by design.
- Panning the map or stowing its cards compacts the header and tucks the chips away. Press the Contacts title to bring them back.
- `wwv link` accepts the first alert it finds, which can be the app's own import prompt or refusal. To screenshot those, open the link with `xcrun simctl openurl <udid> '<url>'` on iOS (the udid is in `wwv status`).
- Don't open the `https://ww-proxy.leviwilkerson.com/c…` or `https://witnesswork.app/contacts…` form on a simulator, and don't drive the link share sheet: both reach the production ww-api (the share sheet fetches a link preview). Use the `witnesswork://import-contact/` form.
- The system document picker (Settings → More → Import Contact) and the share sheet run outside the app; agent-device can't tap inside them on iOS. On Android, agent-device refocuses the app and closes the picker, so use `adb shell input tap` there (`uiautomator dump` fails while agent-device is attached).
- On Android, a `content://media/…` URI (or another app's file provider) is refused as "Invalid File": the file module only reads `file://` and Storage Access Framework URIs.
