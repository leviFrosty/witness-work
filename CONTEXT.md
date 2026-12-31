# WitnessWork

WitnessWork is an iOS, Android and web app that helps a Jehovah's Witness track their personal field-ministry activity — time spent, conversations had, contacts visited, and progress toward monthly and annual goals. The glossary below pins the language used across the codebase.

## Language

### Institutions

**The Organization**:
The worldwide body of Jehovah's Witnesses, directed by the Governing Body at world headquarters in Warwick, NY. Sets doctrine, produces literature, and makes global administrative decisions. The app does not communicate with the Organization directly, but the Organization's reporting requirements (e.g. whole-hour monthly reports) shape the data model.
_Avoid_: "Watchtower" as a synonym (Watchtower is a publication, not the institution).

**Branch**:
A regional or national administrative office of the Organization (e.g. US Branch, Britain Branch). Supervises preaching work and supports local congregations within its assigned territory. The User's monthly **Service Report** ultimately rolls up through their congregation to a Branch — which is why Service Reports must use whole-hour totals.
_Avoid_: "headquarters" (use The Organization for the global body, Branch for the regional office).

**Bethel**:
A common Category of Credit Time, denoting volunteer service performed at a Bethel facility. Behaves identically to any other Credit Time and is gated by the same monthly cap.
_Avoid_: using "Bethel" as a stand-in for Branch — the app only models Bethel as a Category name.

### People

**User**:
The human who installed the app. Owns the profile, preferences, contacts, conversations, plans, and service-time history on this device.
_Avoid_: "publisher" (when meaning the human — that word is reserved for the role).

**Publisher**:
The User's field-ministry role. One of six values: `publisher`, `regularAuxiliary`, `regularPioneer`, `circuitOverseer`, `specialPioneer`, `custom`. Drives entry mode, monthly/annual goals, credit cap, milestone ladder, and which Home/Progress sections render.
_Avoid_: "publisher type", "role" alone (use "Publisher" or "Publisher role").

**Role History**:
Which Publisher role applied to each calendar month. A past month is always reckoned — goal, credit cap, entry mode, and the exported Service Report — by the role that applied then, so changing role never rewrites history. A standing change (e.g. "regular pioneer since September") starts a new role from a month onward; a one-off month (e.g. auxiliary pioneering in March) applies to that month only and the surrounding role resumes. With no recorded history, every month uses the current Publisher role. The User's Publisher preference is always the role the history ends on.
_Avoid_: "status history" (Publisher is the canonical term), treating a one-off auxiliary month as a change of the User's standing role.

**Kingdom Publisher**:
The specific Publisher role whose enum value is `publisher` — a standard, non-pioneer publisher (the "Regular Publisher" in this glossary's prose). Distinct from "publisher" in the everyday JW sense, which denotes a _person_ who shares in the ministry — pioneers and circuit overseers are publishers too. So "Kingdom Publisher" names one role; "publisher" alone never implies non-pioneer.
_Avoid_: labeling a surface that covers every role (e.g. the settings row for the User's Publisher and Profile) as "Kingdom Publisher" — that row is **Profile**.

**Profile**:
The User's identity-shaped data — name, avatar, avatar background, hero background. The bits that say "this is who the User is," surfaced through the Avatar component and the profile feature folder.
_Avoid_: "user info" (Profile is the canonical term). Today the data physically lives inside the preferences store; the conceptual split is real even though the storage isn't separated.

**Preferences**:
The User's settings — Publisher role, Monthly Goal overrides, milestone overrides, plan defaults, sync toggles, theme choice, app icon, etc. Everything the User configures _about how the app behaves_ (as opposed to who they are).
_Avoid_: "settings" (Preferences is the canonical term used in code, store names, and screen routes). Today Preferences and Profile share one store; conceptually they are distinct.

### Field activity

**Time Entry**:
A single logged session of field-ministry time on a given date (hours and minutes, optional tag, optional note, optional LDC / credit flags). The granular record the User adds, edits, or deletes.
_Avoid_: "service report" for the single-entry concept (reserved for the monthly aggregate).

**Service Report**:
The monthly aggregate a User submits to their congregation — total hours, bible studies, and the "did I share this month?" indicator for the Regular Publisher role. Derived from the User's Time Entries for that month, not stored directly.
_Avoid_: "monthly report", "field service report" (those are aliases), and "service report" when referring to a single Time Entry.

**Reporting State**:
The Regular Publisher's monthly check-in status, surfaced primarily on the home-screen widget. Three values: **unreported** (no Time Entry exists for the current month yet), **reportedToday** (a Time Entry was added today — celebratory state), **reportedThisMonth** (a Time Entry exists from earlier this month but not today). Time Rollover entries don't count. Only meaningful when the Publisher is `'publisher'` (checkbox entry mode).
_Avoid_: equating Reporting State with Service Report — Reporting State is an at-a-glance summary of _whether_ anything has been reported; the Service Report is the underlying aggregate.

**Credit Time**:
Ministry time that counts toward monthly hours but isn't ordinary house-to-house preaching — e.g. caregiving for someone with health needs, LDC, Bethel service. Subject to a monthly credit cap (default 55h; unlimited for special pioneers and circuit overseers, or whatever override the User has set).
_Avoid_: "credit hours" (use Credit Time), "non-preaching time".

**LDC Time**:
A specific, common variety of Credit Time: volunteer construction work for Kingdom Halls or Assembly Halls (Local Design / Construction). Pre-flagged on the Time Entry for convenience because it's frequent; otherwise it behaves identically to any other Credit Time and is gated by the same cap.
_Avoid_: treating LDC as a separate bucket from Credit — it isn't.

**Category**:
A User-defined grouping of Time Entries and Plans (e.g. "Bethel", "Hospital", "Morning territory"). Each Category carries whether it counts as Credit Time — for a Plan, the Category is the single source of truth for credit-ness (changing the Category's credit setting retroactively changes the forecast of every Plan referencing it). Categories are the User's organizing scheme for breaking their monthly time into meaningful slices on the Service Report.
_Avoid_: "tag" (legacy field name, less precise — Category is the canonical term).

**Service Year**:
The Jehovah's Witnesses fiscal year. Runs September 1 through August 31 of the following calendar year. "Service Year 2024" means Sept 2024 – Aug 2025. Annual goals, milestone ladders, and the Year tab all reckon by Service Year, not calendar year.
_Avoid_: "fiscal year", "calendar year" — Service Year is the canonical term and it does not equal a calendar year.

**Time Rollover**:
A mechanism that floors a finished month's hours to a whole number (for whole-hour Service Report submission) and parks the fractional remainder on the next month, so the User's Service-Year-cumulative total stays exact. Implemented as a pair of Time Entries sharing a `rolloverGroupId` — a negative entry on the source month's last day and a matching positive entry on the destination month's first day. The pair can be undone atomically. Both entries count toward hour totals but are never ministry: a month or day holding only rollover entries is not shared (`isCountableEntry`).
_Avoid_: "month rollover" alone (ambiguous with Onboarding Backfill); confusing this with the one-time onboarding flow.

**Onboarding Backfill**:
A one-time, ephemeral flow shown during onboarding to a User with an annual goal who installs the app mid-Service-Year. Lets them enter prior months of the current Service Year so projections, milestones, and the Year tab aren't broken by zero history. Runs once per Service Year per install; not a recurring screen.
_Avoid_: "Service Year Catch Up" (legacy file/route name; superseded), "Catch Up" alone (collides with overdue follow-ups in visit context).

### AI-powered features

**Scribe AI**:
The user-facing identity for WitnessWork functionality powered by a third-party large language model (LLM). Scribe AI is a **Conversation** in which the User speaks, types, scans notes or reads paper pages, and the model reads the User's data through tools that run on the device and answers or proposes changes as a **Proposal** (ADR 0032). It can log time, create and change Day Plans, add and update Contacts, and log Visits with follow-ups; it can't delete anything, and nothing is written until the User taps Add. Calls go through ww-api to OpenRouter under a zero-data-retention arrangement; ww-api keeps only usage records, never the conversation. Usage is limited per **Usage Window**. Scribe AI replaced **Notes Import**. It is distinct from the **Assistant**, which is deterministic and does not use an LLM. Any UI surface that uses AI or an LLM — including Scribe AI — should use sparkles iconography where relevant (such as titles, entry points, and primary actions) to make the AI-powered behavior recognizable.
_Avoid_: calling the rule-based Assistant "AI" or "Scribe AI"; presenting LLM-generated output as if it were deterministic; "chat" or "chatbot" in user copy; "credits" for its limits.

**Conversation**:
One Scribe AI thread: the User's messages, Scribe AI's answers, and the Proposals it made, kept on this device only (not synced or backed up; the records it adds sync like any others). A Conversation ends by asking the User to start a new one when its context budget is nearly used; turns are never dropped silently. History lists past Conversations.
_Avoid_: "chat", "session" (a session is a Supporter **Usage Window** and an account session).

**Scribe AI Memory**:
Short notes Scribe AI keeps about how the User works: their own words for things ("the build" means LDC), corrections, lasting preferences, and anything they ask it to remember. Sent with every Conversation so the User doesn't repeat themselves; at most 1,500 characters. It works in the background: Scribe AI saves a note at once, without a Review Card and without saying so in the Conversation, since it changes no records. The User reads, edits, turns off or clears the notes in Settings → Scribe AI memory. Kept on this device only. Never holds a householder's details or text from Visit notes.
_Avoid_: "context file", "profile" (the Profile is the User's publisher details), "learning".

**Proposal**:
What Scribe AI would change after one turn: effects the device validated and resolved but hasn't applied, shown as **Review Cards**. The User adds it (all at once, in order, undone together if one fails), or it is dismissed, or superseded when a correction replaces it. An added Proposal can be undone from the toast or History for 30 days; undo leaves alone records changed since.
_Avoid_: "draft", "preview" (Notes Import's term), "suggestion" (collides with the **Assistant**'s **Recommendation**).

**Review Card**:
One item of a Proposal as the User sees it: time, a Day Plan, or a Contact with its Visit and follow-up, with dates resolved from what was said ("from 'next Tuesday'"). Each can be unchecked before Add. A choice card ("Which Maria?") names more than one matching Contact and blocks Add until the User picks one, picks + New, or unchecks it.
_Avoid_: "suggestion card", "preview row".

**Usage Window**:
A period over which ww-api meters Scribe AI's model usage, shown as percent used and when it resets, never as tokens or messages. Free: a 7-day weekly window that starts with the first use after the last one ended, with a larger limit in an account's first week. Supporter: a 5-hour session window and a 7-day weekly window, sized to be generous. When any window is full, Scribe AI works again when it resets; work already running finishes. Reading paper pages also has a daily page ceiling.
_Avoid_: "credits", "messages left", "unlimited" (no plan is unlimited).

**Quick Actions**:
A Home section with tiles for Add Time (Log Visit when the publisher doesn't log hours), Add Contact and Plan a Day beside Scribe AI's orb, which opens voice. When Scribe AI is unavailable it shows the tiles only. The + sheet's "Speak an update" row is the same entry point.
_Avoid_: "shortcuts" (Siri and Shortcuts are a separate feature).

**Voice Log**:
A Scribe AI input where the User speaks and the device turns speech into text on-device (iOS, and Android 12+ with an on-device recognizer), then sends the text. No audio is saved or uploaded (ADR 0018). Where on-device speech isn't available, Scribe AI opens with the keyboard instead.
_Avoid_: "voice note" or "recording" (nothing is kept as audio), "dictation" alone (the keyboard's dictation is a different, system feature).

**Photo Import**:
A Scribe AI input where the User scans handwritten notes with the document camera (iOS) and the device reads the text on-device into the draft to check before sending. No image is saved or uploaded (ADR 0018). Reading paper pages is different: page images go to ww-api to be read and are metered (ADR 0025).
_Avoid_: "image import", "OCR import" in user copy.

### Imports

**Import**:
Bringing a User's prior field-ministry history into the app from an outside source. Two sources: **MyTime Import** (a structured `.mytimedb` Core Data backup from the MyTime app) and **iCloud Restore** (a prior WitnessWork backup). Both converge on the same internal shape and write into the Contacts, Visits, Time Entries, and Categories stores; an Import is forecast-free history, written straight in. Free-form notes go to **Scribe AI** instead.
_Avoid_: "sync" (Import is a one-time backfill; iCloud Sync is ongoing replication), "migration".

**Notes Import**:
Retired; replaced by **Scribe AI** (ADR 0032). Notes Imports added before can still be undone from Scribe AI's History, under Earlier imports, for a year.

**Import Credit**:
Retired with Notes Import; Scribe AI uses **Usage Windows** instead.

**Empty Import**:
Retired with Notes Import; Scribe AI has no free-empty allowance, since usage is metered by what the model reads and writes.

**Import Warning**:
Retired with Notes Import; Scribe AI flags problems as warnings on **Review Cards** (possible duplicate time, an overlapping Plan, going over the **Credit Time** cap).

### Field activity — visits

**Contact**:
A person the User is engaged with in field ministry. Has identifying info (name, optional phone/email/address), an optional Coordinate for the map, and relationship state (favorite, dismissed-until, custom field values, avatar). Long-lived; outlives any single Visit.
_Avoid_: "lead", "prospect" (those are sales-funnel terms).

**Visit**:
A single field-ministry interaction with a Contact on a given date. May result in a real conversation (someone home, talked) or a not-at-home outcome (no one answered). Carries an optional note, an optional Follow-up, and a Bible Study flag for the User to indicate this Visit conducted a bible study. Visits that came with a Contact someone shared with the User (`receivedAt`) are the sender's ministry: they stay in the Contact's history but count toward none of the User's own figures (Service Report, Progress, profile, widgets, pet, badges).
_Avoid_: "Conversation" (legacy type name — Visit is the canonical term because not every Visit is a conversation).

**Not at Home**:
A Visit outcome indicating no one answered. Recorded as a flag on the Visit so the Contact's history reflects the attempt without inflating real conversation counts.
_Avoid_: treating Not at Home as a separate record type — it's a Visit outcome.

**Bible Study**:
A designation a User applies to a Visit to indicate that a bible study was conducted during that Visit. Aggregated across a month, the Bible-Study Visit count is one of the figures reported on the **Service Report**; only the User's own Visits count, so a study the sender of a shared Contact conducted doesn't, until the User logs their own. In this app, Bible Study is a per-Visit attribute, not a Contact-level relationship status.
_Avoid_: assuming a Contact is "a Bible Study" on the Contact record itself — the app does not model the standing relationship; only the per-Visit designation.

**Follow-up**:
A scheduled future Visit attached to a Visit, optionally with a notification, an optional topic, and a dismissed flag for soft-cancellation. Opt-in per Visit via the Follow Up switch on the visit form (on by default for a conversation, off by default for Not at Home); a Visit without one has no return visit planned. Surfaces in the "Missed Conversations" list and the widget's overdue list when its date passes without being acted on.
_Avoid_: "appointment" (used colloquially but not in code).

**Custom Field**:
A User-defined structured attribute on Contacts (e.g. "Language", "Best time to visit"). The User creates a Custom Field Definition (label, type, sort order); per-Contact values reference the definition by id, so renaming the label doesn't orphan data. Definitions can be archived — hidden from the form but values preserved. Distinct from a Note: Notes are unstructured free-text on a single record; Custom Fields are schema-defined attributes shared across all Contacts.
_Avoid_: "extra field", "user field" (Custom Field is the canonical term).

**Saved View**:
A named filter + sort combination for the Contacts list (e.g. "Bible studies", "Spanish territory"), switched to with one tap from the Contacts screen. Free for all Users (no Supporter gate). References Custom Fields by definition id, so renaming or archiving a field keeps the view working. Doesn't capture the search text.
_Avoid_: "view" alone near the Contacts List/Map switch — that's the Contacts workspace (`contactsView`), not a Saved View; "smart list", "saved search".

### Plans

**Plan**:
The umbrella term for a User's intent to do field-ministry work on a date. Two kinds: **Day Plan** (one specific date) and **Recurring Plan** (a pattern over time). Plans are forecast, not history — they are never "consumed" or "completed" by a Time Entry. Reality lives separately in Time Entries; the app reconciles them visually. Every Plan on a date adds up: each Day Plan and each Recurring Plan instance contributes its own minutes, and none hides another. (Before this rule, a Day Plan hid the date's Recurring Plan instances; installs that predate it had those instances skipped once so their forecasts didn't change.) A Plan may reference a **Category** (surfaced in the UI as the Plan's "Type", mirroring the Time Entry form); the Category alone determines whether the planned minutes are forecast as **Credit Time**. A Plan with no Category — or whose Category no longer exists — forecasts Standard time.

Every Plan has a length. Its start time is optional: an **Anytime** Plan has hours for the day with no set time (stored as `anytime: true`); a Plan with a start time shows as a time range, and its end is always derived from the length, never stored.
_Avoid_: "schedule" (that's the surface that displays Plans, not a synonym), "goal" (that's the hour target).

**Day Plan**:
Intent for a single specific date. Carries the planned minutes, an optional local-wall-clock start time, an optional note, an opt-in notification flag, and a `source` indicating whether the User created it manually or the Assistant inserted it as a Recommendation.
_Avoid_: "scheduled day".

**Recurring Plan**:
A repeating Plan pattern (weekly, biweekly, monthly, or monthly-by-weekday) anchored to a start date with an optional end date. Each instance can be tweaked via a **Recurring Plan Override** (per-instance minutes / start time or Anytime / note) or skipped entirely via `deletedDates`.
_Avoid_: "repeat plan", "schedule rule".

**Recurring Plan Override**:
A per-instance modification to a Recurring Plan for a specific date — adjusts minutes, start time, or note for that one occurrence without changing the underlying pattern. An Override cannot change the Plan's Category: Type is pattern-level. To do a different kind of work on one occurrence, the User skips that instance and creates a Day Plan in its place.
_Avoid_: "exception" (sounds error-related; an override is intentional).

**Route Planning**:
The Supporter feature behind "Plan Route": a day's open **Follow-ups** and **Day Plan** / **Recurring Plan** locations that have map coordinates become stops, which the User orders by hand or has ww-api put in the shortest driving order ("Shortest Order") before the route opens in their default navigation app. It never changes the Follow-ups or Plans it came from.

**Route**:
One day's plan of where to go, built in the route builder: a start (a place and a time), the stops in visiting order (the day's stops plus any the User added: a Contact, a searched place, coordinates, or a pin put on a map), how long they'll stay at each, a finish (the last stop, back to the start, or another place; not a stop, so no time is spent there), and details — notes and the Plan it belongs to. A Plan with a place that starts before the day's first Follow-up (a meeting for field service) is where the Route starts. Buddies are invited to a Route through its Plan: Invitations travel with Plans, so a Route without one makes one to invite them. Arrival times are on-device estimates. One Route per day, saved on the device only (not synced).

**Saved Place**:
Home or the User's Kingdom Hall, saved once in the route builder so a Route can start, stop, or finish there in one tap. On the device only, like Routes.
_Avoid_: "trip" (that's a mileage record), "itinerary", "journey" in UI copy.

### Buddies

**Buddies**:
The product name for WitnessWork's end-to-end encrypted feature that pairs a User with the people they go out in service with (up to 50 today; ww-api publishes the cap in `GET /app/v1/config`), so each sees the others' planned days and times (plus name, photo, and pioneer status if shared) on their calendar. What the User shares is spelled out once, when they start Buddies, and changed in Buddies Settings: for **All Buddies**, or for one buddy over them. Always capitalized and plural, like a product: "WitnessWork Buddies" in full, "Buddies" once the context is clear (the tab, "Buddies Settings", "Delete My Buddies Data"). Artifacts the product owns take the product name — **Buddies Code**, **Buddies Invite**, **Buddies Settings** — never "Buddy code" or "buddy settings". Grammatically singular when naming the product ("Buddies is unavailable").
_Avoid_: "friends", "partners", "buddy system"; lowercase "buddies" when the product is meant.

**buddy**:
A person the User is paired with in **Buddies** — the people-word, lowercase in sentences ("your buddy", "Remove Buddy" in title-case controls). A buddy is either confirmed or still awaiting the inviter's one-tap confirmation; nothing is shared until confirmed.
_Avoid_: capital-B "Buddy" mid-sentence, "contact" (a **Contact** is a householder, never a buddy), "friend".

**Buddies Code**:
The single-use QR code that carries a **Buddies Invite** for in-person pairing, shown from the Buddies header and scanned in-app. Encodes the same link as a Buddies Invite.
_Avoid_: "Buddy code", "QR invite", "pairing code".

**Buddies Invite**:
A single-use link (or its **Buddies Code**) that lets one person request to become the User's buddy. Expires after 7 days; up to 5 invites can be open at once (`maxOpenInvites = 5`), and open invites count against the 50-buddy cap (`MAX_BUDDIES = 50`).
_Avoid_: "buddy request" for the link itself (the request is what the invitee sends back after accepting).

**Ask to Join**:
A User's request to be invited to a buddy's Plan they saw on that buddy's calendar. The buddy answers by inviting them through an ordinary Plan invitation, or chooses Not Now, which the asker is never told about; the request lapses when the Plan starts. "Ask to Join Alerts" is the per-device setting (all buddies, or one) for whether these requests alert.
_Avoid_: "join request" in UI copy (internal term), "Buddy request" (that's pairing).

**Linked Plan**:
A Day Plan added when the User answers Going to a buddy's Plan invitation. It follows its organizer: the day, time, title, place, note, and hours come from the invitation and change with it. Type, the reminder, and the User's own hours are the User's; hours they change stay theirs ("Anna planned 3 Hrs" shows beside them) until they set the organizer's again. It goes away when the organizer cancels or the User says Can't Make It. With Plan Reconfirmation on for the organizer, changing the day or start time takes it off the schedule until the User says Going again.
_Avoid_: "copy", "synced Plan".

**Who's Going**:
On a buddy's Plan the User is invited to, the others going, as its organizer lists them, whether or not the User has answered: the User's own buddies as the User knows them, anyone else by the name and photo they share with All Buddies. Answering Going is what puts someone on it, for everyone invited to see ("Everyone invited sees who's going"); who's invited but hasn't answered, or can't make it, only the organizer sees. Someone on it who isn't the User's buddy can't be added from there: pairing stays a **Buddies Code** or **Buddies Invite**.
_Avoid_: "attendees", "RSVPs", "guest list" in UI copy.

**All Buddies**:
The settings every buddy follows unless they have their own: what they see (photo, pioneer status, **Service Streak**, **Badges**, Plans and how precisely start times show), whether their Plans show on the User's calendar, and Ask to Join and Badge alerts on this device. **Buddies Settings** opens on it; breadcrumbs at the top ("All Buddies / Grace") switch to a buddy's settings. A buddy's own setting has a highlighted layers icon (which shows each level's value) and an undo arrow that has them follow All Buddies again. The pause is for All Buddies only.
_Avoid_: "defaults", "global settings", "inherit" in UI copy; "custom" or "override" for a buddy's own setting; "Reset" wording (the undo arrow says it).

**Buddy Card**:
Internal term for the encrypted payload one User publishes to each buddy: their shared name, photo, pioneer status, **Service Streak**, earned **Badges**, **Pet** (its kind, coat, name and the hat it wears), and planned days and times for the next 8 weeks. Only the name is always on it. Start times can go exactly, as the time of day (Morning, Afternoon, Evening), or not at all; what it carries follows that buddy's settings (their own, else All buddies'), and while the User pauses sharing it carries only who they are, without Plans, streak, Badges, or Pet, for every buddy. The buddy isn't told. Never shown by name in the UI.
_Avoid_: "profile" (the **Profile** is the User's own identity data; a Buddy Card is the shared, filtered copy).

**Buddies Alert**:
A system notification about something a buddy did: accepted an invite, invited the User to a Plan or Follow-up, changed or canceled one, answered, asked to join, earned a **Badge**, or reacted to one. It names the buddy (by the User's nickname for them, if any) and gives the day and time or the Badge, never a householder's details or a Plan's text. The device words it from the encrypted event the push carries; the relay only has a generic template, which shows when the device can't read the event.
_Avoid_: "push" in UI copy.

### Mileage

**Car**:
A vehicle the User logs **Trips** for, named by them ("Mazda CX-5"), with its fuel and fuel economy over time. Archived cars stay in reports. Either the User's own or a **Shared Car**.
_Avoid_: "vehicle" in UI copy (the code's type is `Vehicle`).

**Trip**:
One drive in a **Car**: a date, a distance (or odometer start and end), whether it was a round trip, and an optional note. Its estimated cost is worked out when shown, never stored.
_Avoid_: "trip" for a **Route** or its legs.

**Shared Car**:
A **Car** the User shares with buddies, up to 10 people in all, so everyone on it sees its whole history and can add, edit and delete its **Trips**, fuel setups and prices. Anyone on it can invite their own buddies, so the people on a car needn't all be each other's buddies. The person who shared it removes people and can Stop Sharing. Each Trip shows who logged it; totals count everyone's, and the Mileage screen can show one person's. Leaving, being removed, or Stop Sharing leaves each person a copy. End-to-end encrypted on ww-api (ADR 0056).
_Avoid_: "carpool", "shared vehicle", or "members" in UI copy (say "people on this car").

### Assistant

**Assistant**:
The in-app recommendation engine that proposes Day Plans on the User's behalf to help them reach their monthly goal. Watches the User's Plans, Visits, excluded weekdays, and meeting days; reacts to changes via a deterministic input fingerprint so it re-arms only when the situation actually shifts.
_Avoid_: "AI" — the Assistant is rule-based, not an LLM.

**Recommendation**:
A proposal produced by the Assistant — a set of one or more proposed Day Plans plus a headline and a rationale. The User can accept (the Day Plans are inserted with `source: 'recommendation'`) or dismiss it. Accepted Recommendations live on as ordinary Day Plans. Recommended Day Plans always forecast Standard time — the Assistant never proposes Credit Time, because Credit Time near the cap contributes nothing toward the goal gap the Assistant exists to close.
_Avoid_: "suggestion" (Recommendation is the canonical term across the codebase and i18n keys).

**Recommendation Shape**:
The strategy the Assistant chose for a given Recommendation. One of: **concentrated** (few focused sessions), **distributed** (spread across the horizon), or **recurring** (a pattern that fits the horizon). Drives the headline copy and the visual rendering.
_Avoid_: "recommendation type".

**Off Day**:
A day on which the User does no field-ministry of any kind. The Assistant treats Off Days as a hard exclusion and will not propose Plans for them. Today stored as a set of weekday numbers (the same weekdays each week), but the concept covers any day.
_Avoid_: "excluded weekday" (legacy; "Off Day" is broader and clearer), "rest day" (rest is a separate engine concept inserted between work blocks).

**Meeting Day**:
A day on which the User attends a Kingdom Hall meeting. The Assistant may still propose Plans for Meeting Days but applies tighter per-day caps so the day stays light. Today stored as a set of weekday numbers; the concept covers any day. The User sets them on the **Spiritual Routine** page as two choices, the midweek meeting (Monday to Friday) and the weekend meeting (Saturday or Sunday); the Assistant's settings link there and still read the same days, and **Routine Habits** use them to know when each meeting's prep is due.
_Avoid_: "meeting weekday", "Kingdom Hall day".

### Sync

**Cloud Sync**:
Cross-device replication of the User's data through ww-api, end-to-end encrypted, across iPhone, Android and the web (ADR 0030). The default for a new install. Each device syncs through one option: Cloud Sync, **iCloud Sync**, or off. All sync is free for everyone (ADR 0040).
_Avoid_: "cloud sync" in lower case for iCloud or Google Drive.

**iCloud Sync**:
Cross-device replication of the User's data via Apple's iCloud (ubiquity container) on iOS, or a hidden Google Drive folder on Android (ADR 0019). Free for everyone; it syncs only with devices of the same platform on the same option.
_Avoid_: calling it a Supporter feature (ADR 0040 §1).

**Image Sync**:
A separable, opt-in subsystem that replicates avatar binaries (the User's profile avatar and per-Contact avatars) through the iCloud ubiquity container. Distinct from iCloud Sync of structured data — Image Sync can be turned off independently, and a sender disabling Image Sync leaves receivers with iCloud Markers that never resolve.
_Avoid_: bundling Image Sync into iCloud Sync — they're independently togglable.

**iCloud Marker**:
A placeholder value (e.g. `icloud://contact-<id>` or `icloud://profile`) sitting in an avatar's `value` field on a record pulled from another device whose binary has not yet downloaded. Renders as the initials/emoji fallback. Replaced by a real `file://` URI once the binary lands; persists indefinitely if Image Sync is disabled on either side.
_Avoid_: treating iCloud Markers as broken data — they are valid "image intended, binary unavailable here" placeholders.

**Data Protection Mode**:
The switch the app calls **EU / GDPR mode**. Chosen for the account: turning it on or off on one device asks each of the User's other syncing devices to follow the next time it's used, and a device may stay out (ADR 0068). The choice travels end to end encrypted with the other preferences; the server never learns it. Calendar Sync follows the account's choice.
_Avoid_: calling it per device, or saying it syncs silently.

### Map

**Marker**:
The visual pin shown on the Map for a Contact. Colored by **staleness** — i.e. how long it has been since the User's most recent Visit with that Contact. Four buckets: no Visits at all, longer than a month ago, longer than a week ago, and within the past week. Computed at render time from Visit history, not stored.
_Avoid_: "pin" alone (Marker is the canonical term and it carries the staleness semantic).

**Pin Card**:
The small card beside a Marker (and beside each stop on a Route's map): a colored line over a name. On the Map the line is what the User chose in Settings → Map ("Pin cards show"): the next visit by default (an overdue or upcoming Follow-up, else the last Visit), the last Visit, the Follow-up's topic, a Custom Field, or nothing. Cards go to the most pressing Contacts first and wait, rather than overlap, until the User zooms in.
_Avoid_: "label", "callout" (a callout is the native bubble react-native-maps draws on tap).

**Pin Group**:
One Marker standing for several Contacts whose Markers would sit on top of each other at the current zoom, showing their count and led by the most pressing. Contacts at one address (an apartment building) open as a list; a crowd zooms in to spread out. Worked out per camera position, not stored.
_Avoid_: "cluster" in user copy.

### Monetization

**Supporter**:
A User with an active subscription (monthly, annual, or a promotional grant) or a manually gifted Lifetime Supporter grant. Tips never count. The exact rule, shared by the app and ww-api, is ADR 0014. Unlocks the features gated in `src/lib/featureAccess.ts` — **Route Planning** (which ww-api also refuses to non-Supporters), custom accent color (which also covers avatar and Contact background colors), custom app icon, and buddy color — plus Scribe AI's larger **Usage Windows**, which ww-api enforces. Turning off renewal does not end paid access; Supporter status ends when no qualifying entitlement remains active.
_Avoid_: "subscriber", "premium user", "paid user" (Supporter is the canonical, donation-framed term used throughout the UI).

**Subscription Cancellation**:
Turning off renewal of a Supporter subscription. Paid access can continue until expiration. Distinct from abandoning a purchase sheet before completing a purchase.
_Avoid_: treating cancellation as immediate loss of Supporter access.

**Supporter Pause**:
A break from paying that a Supporter chooses in Manage Subscription instead of cancelling. It starts when the current period ends and resumes automatically. On iOS it is a free App Store promotional offer for 1, 3, or 6 months, at most once per 12 months; Supporter features stay on. On Android it is Google Play's native pause for 1–3 months, during which Supporter features pause too. See ADR 0016.
_Avoid_: calling the iOS version a pause of access. Sync never pauses with Supporter access (ADR 0040).

**Subscription Lapse**:
The end of access provided by a Supporter subscription, including expiration after billing trouble. Lapse feedback applies within 30 days of confirmed expiration, including any billing grace period, and excludes refunds and free trials. Resubscribing removes lapse-feedback eligibility. See ADR 0013.
_Avoid_: assuming every lapse was an intentional cancellation; treating revocation of a gifted entitlement as a subscription lapse.

**Donor**:
A User who has made one or more **Tips**. Recognized in the UI with a heart icon. Does **not** receive Supporter features — Donor and Supporter are independent statuses. A User can be both, neither, or only one.
_Avoid_: "donator" (colloquial; use Donor).

**Tip**:
A one-time payment a User can make to support the project. Confers **Donor** status (heart icon) but does not grant Supporter features.
_Avoid_: treating Tip as a tier of Supporter — it isn't.

**Paywall**:
The screen that presents both the Supporter (recurring) tier and the Tip (one-time) tier. Reachable via `RootStackParamList.Paywall`, optionally pre-routed to a tier via `initialTier: 'supporter' | 'tip'`.
_Avoid_: "purchase screen" (Paywall is the canonical name despite the donation framing).

### Tenure

**Full-Time Service**:
The umbrella status covering Publishers who serve full-time: regular pioneer, special pioneer, and circuit overseer. These three roles share a single Tenure clock — the User can move between them without resetting it.
_Avoid_: "pioneering" alone (pioneering is one form of Full-Time Service, not the umbrella).

**Tenure Type**:
Which Tenure clock applies to the User's current Publisher. Two values: **Full-Time Service** (regular pioneer, special pioneer, circuit overseer) and **Auxiliary Pioneer** (regularAuxiliary). The Regular Publisher and Custom roles have no Tenure Type — they don't track tenure at all.
_Avoid_: equating Tenure Type with Publisher — multiple Publishers map to the same Tenure Type.

### Goals

**Monthly Goal**:
The User's target field-ministry hours per month. Set per-Publisher via role defaults (e.g. 50 for regular pioneer) or, for the Custom role, by free-text input. Drives the timer, projections, and the Year tab. Zero for Regular Publisher by default; a Regular Publisher with **Hours Logging** on may set one.

**Hours Logging**:
A Regular Publisher's opt-in to log hours for themselves. Off by default, but asked once with no answer pre-selected: in onboarding right after the role, or, for anyone set up before that question, in the notifications tray. Any answer, including switching it in Settings, retires the question. When on, the hours-tracking surfaces appear (Add Time, timer, Progress tab, calendar widget) and an optional Monthly Goal (default 0) is revealed. It does **not** change the Service Report: the congregation report for a Regular Publisher is always the "shared in ministry" yes/no, so `entryMode` stays `'checkbox'`. Any logged Time Entry also counts as "shared", so the checkbox and the hours never disagree. Hours-mode roles always track hours; the preference is ignored for them.
_Avoid_: "hours mode" for this — that term is reserved for the hours-mode roles' _entry mode_.
_Avoid_: "monthly hour goal", "monthly target".

**Annual Goal**:
The User's target field-ministry hours across one Service Year. Derived as **Monthly Goal × 12** — not independently settable. When the **Role History** changes within the Service Year, each month contributes its own role's Monthly Goal when that role carries an Annual Goal (so a pioneer appointed mid-year has a prorated goal). Drives the milestone ladder's terminal rung and the Year tab's progress math.
_Avoid_: "year goal", "yearly goal" (ambiguous between calendar year and Service Year — Annual Goal is the canonical term and is always reckoned by Service Year).

**Projected Total**:
The adjusted total a User's Service Report would show if every remaining Plan in the period became reality. Logged and planned time are combined into Standard and Credit buckets and the same credit-cap rules that govern a finished month are applied to the combined result — so a Projected Total never displays a number the actual report could not reach. The "planned" portion shown alongside it is the Plans' _effective contribution_ to that reachable total, not their raw sum (planned Credit Time squeezed out by the cap doesn't count). For a Service-Year scope the cap is applied month by month — the month is the unit the credit cap governs; there is no annual cap. Standalone "planned" figures elsewhere in the app are raw intent (what the User scheduled) and are never cap-adjusted; the cap is solely the Projected Total's concern.
_Avoid_: "estimated total", "forecast total" (Projected Total is the canonical term); treating projected as logged + raw planned (the cap can make those differ).

**Milestone**:
An interim hour rung the User progresses through on the way to their Annual Goal. Each Publisher has a default ladder (e.g. 30, 50, 100, 200, 350 for regular pioneer); the Annual Goal itself is appended as the final rung at read time, never stored. Users can override the interior ladder.
_Avoid_: equating Milestone with Annual Goal — the Annual Goal is the terminal rung, not a Milestone in itself.

**Achievement Tier**:
A per-month celebration tier earned when the User's adjusted hours hit at least 100% of their Monthly Goal. Four levels: **Reached** (100–109%), **Exceeded** (110–149%), **Crushed** (150%+), and **Record** (a rolling 12-month personal best, awarded only to months that also met the goal). Applies to one finished month at a time; independent of Milestone progress.
_Avoid_: "achievement" alone (ambiguous), "tier" alone (ambiguous with subscription tiers).

**Service Streak**:
How consistently the User keeps up their ministry, shown as a flame and a count from its first day (celebrated, and reminded about, once it reaches 3). For every hours-mode role it counts **kept planned days** in a row: a day with a Plan (more than 0 minutes) and any Time Entry that day, however short of the Plan. Days without a Plan neither add to it nor break it. For the Kingdom Publisher it counts months in a row with any Time Entry, the "shared" checkbox included. A planned day can still be kept through the day after it (a month, through the month after it); the streak ends once that passes with nothing logged. It's derived at read time from Plans and Time Entries, so keeping a day doesn't mark or consume its Plan (ADR 0003), and removing a Plan takes its day out of the count. Shared with buddies in the Buddy Card unless the User turns it off. The Show streak preference hides it everywhere (Home, Profile, buddies' streaks, celebrations, Streak Reminders) and stops sharing it; being derived, it returns as it stands when turned back on.
_Avoid_: "weekly streak" (no week is involved), "completed plan" (Plans are never completed; a planned day is kept).

**Tenure Start Date**:
The date the User's current consecutive tenure in their current Tenure Type began. Persists across role changes _within_ the same Tenure Type (e.g. regular pioneer → circuit overseer keeps the clock). Resets whenever the User changes to a Publisher of a different Tenure Type — including any move to Regular Publisher, Custom, or between Full-Time Service and Auxiliary Pioneer (those are distinct Tenure Types). Display label is role-dependent: "regular pioneer since…", "circuit overseer (full-time service) since…", "auxiliary pioneer since…".
_Avoid_: "pioneer start date" (legacy field name; misleading because auxiliary tenure is also stored here despite not being "pioneering" in JW vernacular).

**Founding Supporter**:
A current Supporter whose Supporter `since` date (the earliest original purchase date among active qualifying entitlements) is before the Supporter tier launched in 1.38.2 (cutoff: start of 2026-05-21 UTC). They supported the project before Supporter perks existed. Recognized in the UI as gratitude but **not a separate tier in code**: they receive the same perks and gating as any other Supporter, and Founding can't be bought or earned now. It is derived from RevenueCat, so it follows Supporter status across devices and nothing is stored. A Founding Supporter who lapses loses the recognition with all other Supporter UI, and regains it on resubscription only if the store still reports the original purchase date. Promotional and Lifetime Supporter grants count by their grant date; Tips never count. See ADR 0015.
_Avoid_: "legacy supporter" (sounds deprecated), "existing supporter" (administrative tone), "OG supporter" (slang).

### Badges

**Badge**:
A keepsake the User earns on-device for a steady habit: one **Badge Level** of a **Badge Collection**, or a **One-time Badge**. Every Badge counts calendar months, never hours, goals, or minutes, so every **Publisher** role earns at the same pace (ADR 0052), and none depends on an unbroken run of months; the **Service Streak** is separate, and no Badge reads it. Once earned it is never revoked, even when the records behind it are deleted. Badges reached by history (a device's first evaluation, an Import, a restore, or any month older than last month) are stored quietly with one summary. A Badge earned live is announced to buddies; right after the User's own action it drops in as an **Unlock Toast** (tapping opens the full-screen celebration), and otherwise—or if not acted on—waits in the notifications tray via `useBadgeNotifications` (ADR 0021, ADR 0034). Shown on the User's **Profile**, the Badges screen, and the **Buddy Card**; the Show badges preference hides them everywhere without forgetting them.
_Avoid_: "achievement", "award", "trophy", "reward" (and **Achievement Tier**, the monthly-goal celebration); "badge" for the app icon's unread count (say "app icon badge") or for UI pills and labels (`SinceBadge`, `StreakBadge`, the Buddies Alpha badge).

**Badge Collection**:
One habit that grows through four **Badge Levels** sharing one illustration. Nine collections: Sharing the Good News (months with a Time Entry or the shared checkbox), Year Round (Service Years with at least 10 shared months), Reports Sent, Ready to Go (months with a Plan, once its day arrives), Kind Words (months with a real conversation), Return Visits, Next Time (months with a Follow-up that has a topic), Keeping in Touch (most months with one Contact), and Two by Two (months a buddy went along; only where **Buddies** shows). Each counts months, so a collection moves at most one step a month; both halves of a **Time Rollover** never count.
_Avoid_: "category" (that's a Time Entry **Category**), "track", "series".

**Badge Level**:
A step within a Badge Collection: 1 Bronze, 2 Silver, 3 Gold, 4 Pearl. Stored as a number, so renaming a level never touches saved data.
_Avoid_: "tier" (collides with **Achievement Tier** and subscription tiers), "rank", "level up".

**One-time Badge**:
A Badge for a single first, with no levels: First Bible Study and First Buddy. Hidden until earned, so it never reads as a target, and never announced to buddies. First Bible Study stays off the **Buddy Card** in data protection mode.
_Avoid_: "secret badge", "achievement".

**Badge Reaction**:
A buddy's one-tap reply to one of the User's **Badges** (the Encourage idea, shipped for Badges): one of six preset reactions (🎉 🎊 🔥 👏 👍 🙌), never free text. One per buddy and Badge; choosing another replaces it. Only active buddies react, only to Badges on the User's **Buddy Card**, and only the Badge's owner sees who reacted, on that Badge's full-screen view and in the notification bell. Its **Buddies Alert** names the buddy and the Badge ("Anna reacted 🔥 to your badge") and follows Badge Alerts.
_Avoid_: "like", "comment", "kudos", "emoji reply".

### Pet

**Pet** (Companion):
The User's one opt-in Pet Companion on Home: a small pixel-art pet (lion cub, pup, kitten, donkey or lamb, in a chosen coat, and one hat or none) that lives in a room and stays happy while the User keeps going out in the ministry. "Change Pet" changes its species and coat but keeps the same companion: its name, **Hearts**, history, room and **Keepsakes**. Releasing it removes it from every synced device. Shared with buddies in the **Buddy Card** unless the User turns it off; on a day the User has a Plan with a buddy who shares one, that buddy's pet visits. Its room items and hats are bought in the **Shop** with **Coins** and stay owned for good (ADR 0035); items opened up before the Shop stay owned too. **Secret items** (hats and room items) open up on their own milestones instead, mostly **Badges**; until then they show only as a silhouette and a question mark, never saying what opens them. Pets never speak in words, and nothing about them is triggered by hours.
_Avoid_: "avatar" (that's the **Profile** picture), "virtual pet"; ghost, halo, angel or "went to heaven" imagery for a pet that died.

**Hearts**:
The Pet's wellbeing, ½ to 5 in half steps (0 once it died). Replayed day by day from synced records, never stored (ADR 0054): it starts at 3 on the adoption day, each active day (a Time Entry including the checkbox, a Visit, or a Plan saved that day; never a Time Rollover) adds one up to 5, and from the 10th quiet day half a heart fades every 3 days down to ½ (asleep). After 60 quiet days the pet died. In a month whose role reports only whether it shared (the Kingdom Publisher), an active day fills all 5 instead and they hold through the next month before quiet days count (ADR 0031). Tapping it records a wake, back to 1. 365 days in a row at 5 turns them gold.
_Avoid_: "health", "lives", "HP", "score".

**Lamp**:
The lamp in the Pet's room, whose brightness (0–5) follows the Pet's **Hearts**, a level for each whole heart, and goes out when it died (ADR 0035).
_Avoid_: "streak light"; showing a streak count next to it.

**Keepsake**:
A small gift (olive, fig, pebble, feather or lily) the Pet leaves on its rug on some days after 30 days in a row at five **Hearts**; the same days on every device. Tapping it keeps it; the newest few sit on the window sill. Distinct from **Badges**, which the app's own Badge copy also calls keepsakes in prose.
_Avoid_: "reward", "loot", "collectible".

**Coins**:
The Pet's one currency, gold coins, earned since adoption: 10 for each day out (a Time Entry, the checkbox included, or a Visit the User logged; never a Plan or a Time Rollover), 10 more for each Planned day kept (a day with a Plan for some time and time logged), and 100 for each **Service Streak** milestone it reaches, only while streaks are shown. A month whose role reports only whether it shared earns at least 80 once it has a Time Entry. **Spiritual Routine** pays too: 4 for each day of Bible reading, 4 for each day of personal study, 5 for each meeting's prep, 5 for each worship evening, and 500 for a finished **Reading Plan**; a day out is still worth more than any one Routine Habit. Replayed from records like **Hearts**, never stored; only what the Shop sold is (ADR 0035). Every amount was multiplied by 10 at once when Routine arrived (ADR 0057), so nobody lost anything; purchases are still stored at the old price and read ×10, so an older build stays right about ministry coins and only misses what Routine earned. A purchase costs the lower of what was paid and today's price, so cutting a price gives the difference back (ADR 0066). Never sold for money, never granted by Supporter status.
_Avoid_: "thread" or "dye" (earlier drafts' currencies), "points", "gems", "credits", "money".

**Reward stack**:
How what a save earned the Pet plays where the User is: a line for each source ("+10 Time added", "+10 Planned day kept", "+100 Streak milestone · 5", "+4 Bible reading") stomps in, the total slams and drops into the Pet's coins, which count up. It plays above the confirming toast, inside a streak celebration for a milestone, or over the Pet's Home card for what was earned elsewhere. A tap skips it; Settings → Rewards turns it and its sounds off.
_Avoid_: "combo meter", "loot", "jackpot".

**Shop**:
Where the User spends **Coins** on the Pet's hats and room items, from the **Locker** (its Shop button, or the More in Shop card that ends a part's items) or the Pet's Home card menu. It only sells: each item is bought once, put on at once, and owned for good, after which the Shop just marks it owned; **Secret items** are never sold. Prices run from 30 to 960 coins; the five dearest hats are **Rare hats**, and every room part it sells has **Uncommon and rare room items** too. The **Study corner** is a room part with no starter item: it stays empty, and isn't drawn, until the User buys one of its 6–8 pieces, which any Pet owner can buy whether or not **Spiritual Routine** is on. Nothing in it costs money.
_Avoid_: "store" (that's the App Store or Play Store), "market", "loot", "gacha"; "unlock" for a purchase.

**Uncommon hat**:
One of the eleven **Shop** hats with one moving part, from Propeller to Balloon, framed in green on its Shop and **Locker** cards. Selecting one that reacts to a pat or to new **Coins** plays the pat, and buttons under its card preview each reaction. The name is for code and docs; the app shows the frame, not the word.

**Uncommon and rare room items**:
The two uncommon and two rare items of each room part the **Shop** sells (wall pattern, floor, bed, shelf, light, **Study corner**), framed in green and blue like **Uncommon hats** and **Rare hats** and priced like them (190–300 and 390–840 coins). An uncommon one has one moving part (an hourglass, a wave on the shore). A rare one moves, changes the room around it, and reacts to a pat and to new **Coins** (koi pond, campfire, Northern lights), with the same preview buttons under its card. Only lights read **Hearts**, through the lamp level, as every light does (ADR 0045).

**Rare hat**:
One of the five dearest hats in the **Shop** (Fishbowl, Carousel, Model railway, Planetarium, Little fig tree), framed in blue on its Shop and **Locker** cards. It moves, changes the room around it, and reacts to a pat and to new **Coins**. Selecting one plays its pat reaction, and buttons under its card preview each reaction. Like every hat, it never reads **Hearts** or the **Service Streak** (ADR 0044). The Little fig tree grows with days out since it was bought, in six stages; it can't be bought grown.

**Locker**:
The Pet's details, opened from its Home card: its name, **Hearts** and **Coins** beside the **Shop**, then its room and, part by part, only the hats and room items the User owns, put on with a tap. What's for sale or still secret never shows there; that's the Shop's. Its cog opens the Pet's settings. Like the Shop, every Pet screen past the Home card has the game look (washi paper, pixel frames).
_Avoid_: "inventory" or "bag" in copy (the screen goes by the Pet's name; its menu item is "Hat & Room…"), "Decorate Room" for the whole screen.

### Spiritual Routine

**Spiritual Routine**:
The User's opt-in daily check-off of personal spiritual activities beside their ministry: five **Routine Habits** shown on a Routine card on Home. Checking one off is its circle; tapping the habit itself opens its own screen (today, its heat map, recent days, and for a **Reading Plan** the next portions). The Spiritual Routine screen lists them all. Free, and set up from a Home invite or Settings. It's private: it stays on the User's devices, sync and backups, and never shows on the **Buddy Card** or the **Service Report**. While a **Pet** is adopted, each check earns **Coins**; it never adds **Hearts**, which stay about the ministry. There's no Routine streak and no Badge for it yet. Turning a habit, or the whole feature, off hides it and stops its reminders, but its history and the coins it earned stay, and come back as they were when it's turned on again. A day can be checked back to the start of the previous week.
_Avoid_: "habit tracker", "habits" as the feature name, "streak" (Routine has none), "score", "magic".

**Routine Habit**:
One thing the User checks off in **Spiritual Routine**: Bible reading (each day), personal study (any day; by default once a week, or a number of times a week, or chosen weekdays; every session counts, one a day), midweek meeting prep and weekend meeting prep (once each in a Monday–Sunday week, shown on Home from a number of days before that **Meeting Day** through it, chosen separately for each meeting (two by default, never before that week's Monday), or all week when no Meeting Days are set), and family worship (once a week, on a chosen evening or any day). A daily reminder at a chosen time lists what's still open; it's off by default and skips days with nothing left.
_Avoid_: "task", "chore", "goal" (that's the monthly hours **Goal**).

**Reading Plan**:
How the User's Bible reading is set: Read today (the default, a check for the day) or a plan: the Bible in a year in book order, the Bible in a year in order of events (approximate), or their own (a start book and 1–10 chapters a day, around to where it began). Each day's check reads the next portion and also counts as that day's Bible reading; reading ahead is allowed. A plan moves by position, never by date, so time away never puts the User behind: it shows "Day N of M" and waits where they left off. Its screen lists the next portions and keeps what's been read in a collapsed Completed list. It shows the day the plan started (which the User can correct) and, at a reading a day, the day it would finish. The User may set a finish date of their own; the screen then says how many extra readings, or readings a day, reach it, and never shows a backlog. Switching to another plan keeps the old one's progress for when they come back to it. Finishing pays 500 **Coins** and is celebrated once. Plans are the app's own; nothing is pulled from jw.org.
_Avoid_: "behind schedule", "missed days", "catch up", "streak".

### Update intros

**Reveal update**:
An app version bump that earns its own dedicated full-screen reveal on first launch. `WhatsNewSheet` is **suppressed entirely** for that version transition — the reveal IS the update intro for the audience(s) it serves. Reserved for major rollups or moments worth a ceremony (e.g. the 1.38.2 Milestone Update, or the 1.44 Together Update, where the splash collapses into the app tile and a short picture-led tour of the release follows). Each has a name, shown on the reveal and as the release's badge in What's New. A single Reveal update can chain multiple audience-specific reveals (e.g. a universal reveal followed by a Supporter-only thank-you for users who were already Supporters at upgrade). Each reveal in the chain tracks its own one-shot engagement; the update reveal stores it against its version, so the next Reveal update starts fresh. Non-audience users on a Supporter-targeted Reveal update still see `WhatsNewSheet` — they need to know about the version.
_Avoid_: "modal update", "big update" — **Reveal update** is the canonical term.

### Takeovers

**Takeover**:
Anything that covers the app without the User asking for it right then: the update reveal and What's New, a **Service Streak** celebration, and the badges welcome or history summary. A Badge's celebration and a pet item's reveal open only when the User taps its **Toast** or tray item (ADR 0034), then wait their turn like any Takeover. One shows at a time, through a single arbiter (ADR 0021), in that order of priority, with a short gap between two; nothing new takes over while the profile overlay, the notification bell, a sheet, or a pushed screen is open, or while the app is in the background. A streak celebration is a Takeover only right after the User's own action (Add Time, the checkbox, saving a visit or Plan, sending a report, answering Going, confirming a buddy); otherwise the moment arrives quietly, as the streak chip's flare, and a Badge or pet item waits in the notification bell. Push taps and links wait until no Takeover is showing. Buddies' moments are never Takeovers; they live in the notification bell.
_Avoid_: "modal", "popup", "interstitial" (say which Takeover), "celebration" for the update reveal or the welcome.

### Toast

A short message that shows over the app and leaves on its own (`docs/toasts.md`). Its intent decides where it goes. The result of the User's own action (saved, copied, failed, Undo) answers at the bottom. An **Unlock Toast** (a Badge just earned, a pet item just opened up) or an alert drops in from the top. Toasts stack, newest in front, and a swipe lets one go. Tapping an Unlock Toast opens its full-screen moment; one nobody acted on waits in the notification bell. Toasts aren't the notification bell: the bell is a separate list that features add their own items to.
_Avoid_: "snackbar", "banner", "popup", "notification" for a toast; "reward" for an Unlock Toast.

### Localization

**Language**:
The User's chosen translation locale — which set of strings (English, Español, 日本語, …) the app renders. One of the supported `TranslatedLocale` values. Controls the _words_ the User reads, including month and weekday **names**. Defaults to the device language when the User has made no choice. Nineteen ship; Arabic is the one right-to-left Language, so it also mirrors the layout and writes numbers in Arabic-Indic digits (ADR 0053).
_Avoid_: "locale" alone (ambiguous — it historically meant both Language and formatting; the two are now distinct concerns), "region" (region governs format, not words).

**Format Region**:
The User's chosen formatting conventions — date ordering (`DD/MM` vs `MM/DD`), 12- vs 24-hour time, the default first day of week, and how numbers are written (`1,234.5` vs `1.234,5`, including the thousands separator in counts such as `97,800 coins`) — selected **independently of Language**, so "English language, Australian formats" is expressible. Supplies the _defaults_ for the per-axis controls below; each can still be overridden individually. Defaults to the device region. Sourced from the conventions moment already carries for each locale, not a separate dataset.
_Avoid_: "locale" (Language and Format Region are deliberately separable), "date format" (date order is only one of the things Region governs).

**Start of Week**:
Which weekday a calendar week begins on across the app (calendar grids, weekday-label rows, recurring-plan math). A standalone preference that defaults from the **Format Region** but is independently overridable.
_Avoid_: "first day" alone (ambiguous with first-of-month).

**Clock Format**:
How a _point in time_ renders — 12-hour (`1:30 PM`) vs 24-hour (`13:30`). Defaults from the **Format Region**, independently overridable.
_Avoid_: "time format" (overloaded with Duration Format — "time" alone never disambiguates point-in-time from length-of-time).

**Duration Format**:
How a _length of time_ renders — decimal hours (`15.5`) vs unit-labeled (`15 Hrs 30 Mins`). A stylistic preference, **not** governed by Format Region (no region has a conventional way to write ministry time). Applies to all measured/computed durations app-wide.
_Avoid_: "time display format" (legacy label; the persisted key `timeDisplayFormat` survives but the User-facing term is **Duration Format**), "hours display" (the setting formats all durations, not only hour-denominated report totals).

## Relationships

- A **User** has exactly one **Publisher** at a time.
- A **User** logs many **Time Entries**.
- A **Service Report** for a given month is the aggregate of the User's **Time Entries** in that month.
- A **Service Report** uses whole-hour totals because it is submitted up to a **Branch**, which is part of **The Organization**.
- A **Time Entry** belongs to one **Category**; a Category determines whether the entry is **Credit Time**.
- **LDC Time** and time spent at **Bethel** are common Categories of Credit Time.
- A **Service Year** contains 12 months; **Time Rollover** moves fractional minutes across month boundaries within a Service Year to preserve cumulative accuracy.
- A **Contact** has many **Visits**; a **Visit** belongs to one **Contact**.
- A **Visit** is either a real conversation or a **Not at Home** outcome.
- A **Visit** may be marked as a **Bible Study** and may carry a **Follow-up**.
- A **Plan** is forecast; a **Time Entry** is history. They are not joined by data.
- The **Assistant** produces **Recommendations**; an accepted Recommendation becomes one or more **Day Plans**.
- An **Off Day** is a hard exclusion for the **Assistant**; a **Meeting Day** is a soft cap. If a day is both, **Off Day** wins.
- **Cloud Sync**, **iCloud Sync** and Google Drive Sync are for everyone, never **Supporter**-gated, and never pause when Supporter access lapses (ADR 0040 §1). **Image Sync** is opt-in within iCloud Sync and toggles independently per device.
- A **User** can independently be a **Supporter**, a **Donor**, both, or neither. Donor status comes from one or more **Tips**; Supporter status comes from an active subscription or a Lifetime Supporter grant (ADR 0014).
- A **Publisher** maps to at most one **Tenure Type**. **Full-Time Service** covers regular pioneer, special pioneer, and circuit overseer. **Auxiliary Pioneer** covers only regularAuxiliary. Regular Publisher and Custom map to no Tenure Type.
- The **Tenure Start Date** persists across Publisher changes within the same Tenure Type and resets across Tenure Type changes.
- Each calendar month has exactly one **Publisher** role, resolved from the **Role History**; a **Service Report** is always exported in its month's role.
- A **Monthly Goal** determines an **Annual Goal** (`Annual = Monthly × 12`); the Annual Goal is never set independently.
- A **Badge Collection** has four **Badge Levels**; a **Badge** is one earned level or a **One-time Badge**. Badges only accumulate: deleting records never removes one.
- A **Buddy Card** carries the highest earned **Badge Level** per Badge Collection and earned One-time Badges (never counts, dates, or progress); turning off badge sharing in Buddies Settings leaves them off.
- A buddy has at most one **Badge Reaction** per **Badge** of the User's; a newer one replaces it, and it goes when that buddy does.
- A **Trip** belongs to one **Car**; on a **Shared Car** it names who logged it.
- Sharing a **Car** takes **Buddies**, but people stay on a **Shared Car** when they stop being buddies.

## Example dialogue

> **Dev:** When the **User** logs a **Time Entry** with the LDC flag, does the **Service Report** show that as LDC hours or as **Credit Time**?
>
> **Domain expert:** Both. **LDC Time** is just a kind of Credit Time — the LDC flag lets the Service Report break it out as its own line, but the cap math counts it as Credit. Same goes for **Bethel** — different label, same bucket.
>
> **Dev:** What about a **Visit** marked **Not at Home** — does that bump the Service Report's bible-study count?
>
> **Domain expert:** No. **Bible Study** is a per-Visit designation the User applies. A Not-at-Home Visit can't be a Bible Study by definition. The bible-study count only includes Visits the User explicitly marked.
>
> **Dev:** If a regular pioneer becomes a circuit overseer, does the **Tenure Start Date** reset?
>
> **Domain expert:** No — both are **Full-Time Service**, so the clock keeps running. It only resets if the User moves to a Publisher with a different Tenure Type — back to Regular Publisher, or over to Auxiliary Pioneer.
>
> **Dev:** If the **Assistant** produces a **Recommendation** and the User accepts it, does that count toward their **Annual Goal**?
>
> **Domain expert:** No. Accepting a Recommendation creates **Day Plans** — Plans are forecast, not history. Only Time Entries count toward the goal. The User still has to actually go out and log the time.
>
> **Dev:** A User sends a **Tip** from the **Paywall**. Are they a **Supporter**?
>
> **Domain expert:** They're a **Donor** — gets the heart icon. Tips don't grant Supporter features. Supporter status comes from an active subscription (or a gifted Lifetime grant) and unlocks **Route Planning**, higher Scribe AI limits and personalization. Sync is for everyone.

## Flagged ambiguities

- "publisher" was used historically to mean both the human User and the role. Resolved: **User** is the human; **Publisher** is the role. The leaf role whose enum value is `'publisher'` is referred to in glossary prose as **"the Publisher role"** or **"Regular Publisher"** to disambiguate; its user-facing label is **Kingdom Publisher**.
- Resolved: the canonical noun for Supporters who were already subscribed before the Supporter Reveal update is **Founding Supporter** (see Monetization entry).
- "badge" names three things in the codebase: the earned keepsake, the app icon's unread count, and small UI pills. Resolved: an unqualified **Badge** is the keepsake; say "app icon badge" for the count.
