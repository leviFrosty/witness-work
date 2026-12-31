# WitnessWork verification map

This folder is the maintained source for verifying WitnessWork's user-facing behavior. Read this index before driving the app, then use the matching feature file as the recipe. Commands assume `alias wwv="node scripts/verify/ww-verify.mjs"` from the worktree root.

## Baseline preconditions

- `wwv up --platform <ios|android>` has printed its JSON summary.
- `wwv doctor` passes.
- Seed the scenario the feature file names, using `wwv seed <scenario>`. Never reuse state left over from another recipe.
- Run `wwv ad snapshot -i` after every seed, before using selectors. A seed can re-layout the screen, and stale geometry sends taps to the wrong control.
- The device locale is en-US, so labels match `src/locales/en-US.json`.

## Driving conventions

- UI actions go through `wwv ad …`, using agent-device with this run's session. Prefer `label="…"` selectors, and add `role="button"` when a text label and a control share a name (e.g. "Hours").
- Bottom sheets are native (`@/components/ui/Sheet`) and present above everything, native modals included. Close one by tapping the dimmed area above it, swiping it down from its grabber, or Android's Back. The screen behind stays in the tree, so when a label is in both (e.g. "Add Time"), tap the sheet's by coordinates. `e2e/maestro/plan-through-sheets.yaml` re-proves the Quick Action and picker sheets.
- State setup goes through `wwv seed`, `wwv flag`, `wwv nav` and `wwv eval`. Setup is never the proof.
- Limited photo access (iOS): every library pick (avatar, note photos, Scribe AI pages) then opens the app's own "Choose a Photo"/"Choose Photos" sheet with only the shared photos and Manage, not the system picker. `up` grants full photo access on every launch, so to set it up: `xcrun simctl privacy <udid> reset photos com.leviwilkerson.jwtimedev`, relaunch without `up` (`wwv ad open com.leviwilkerson.jwtimedev "exp+jw-time://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A<metro port>" --relaunch`), press "Choose photo" on a Contact Form's avatar, then "Select Photos" in iOS's prompt, and tap photos and the ✓ by coordinates. Manage opens the same system selection above the sheet.
- A flow worth re-running belongs in `e2e/maestro/` as a supported Maestro subset (`scripts/verify/flows.mjs`). Add `# seed:` and `# assert:` headers.

## Proof and skip reporting

- Capture the user action and the resulting state: the settled diff or `wwv ad wait text`, plus `wwv shot <label>`.
- Mutation proof needs a read-back. Either use `wwv eval` on the store, or reopen the record from a second screen.
- `wwv errors` must be empty at the end of every recipe.
- Record the platform, device, scenario and entry point with each artifact.
- Report an unreachable path with the command attempted and the unmet precondition. Never report a skipped entry point as verified through a different one.

## Feature entry contract

Each feature file starts with an H1 and one paragraph of user-visible behavior, then exactly four H2s in this order: `Sub-features`, `How to get to it (user POV)`, `Driving it with ww-verify`, and `Gotchas`. Keep implementation details out. Name only user paths, stable labels, required state, commands, and observable proof.

## Features

- [Onboarding](./onboarding.md) covers the fresh install welcome, the publisher-type choice, the Buddies step and finishing setup.
- [Time entry](./time-entry.md) covers logging time from the Home card, the Quick Action menu, the `add-time` deep link and a day's sheet, with read-back.
- [Contacts and visits](./contacts-visits.md) covers creating a contact, logging a visit and follow-ups, and the `contact/:id` deep link.
- [Rich notes](./rich-notes.md) covers the full-screen note editor (formatting toolbar on the keyboard, checklists, links, photos) from every note field, and how notes read back.
- [Schedule and plans](./schedule-plans.md) covers the month calendar and its resizable day sheet, creating a plan, Plan Details and the `day` deep link.
- [Progress and goals](./progress-goals.md) covers the Month, Year and All-time tabs, pace and projection for pioneers, and the checkbox report for publishers.
- [Buddies](./buddies.md) covers the feature, which needs the local ww-api relay, two-device invites, and the onboarding entry point.
- [Shared Cars](./shared-cars.md) covers sharing a car through Buddies on two devices (iOS and Android) plus a headless third person, the car form's People, the Mileage person filter, Logged By, endings with their copies, and a single-device made-up car (`__WW_DEV__.sharedCars.addLocalCar`, `e2e/maestro/shared-cars.yaml`).
- [Service Streaks](./streaks.md) covers the Home streak chip and countdown, the milestone celebration, streak reminders and buddies' streaks over the local relay.
- [Calendar Sync](./calendar-sync.md) covers connecting a calendar, publishing Follow-ups, disconnecting, and Android's calendar provider read-back.
- [Cloud sync](./cloud-sync.md) covers Cloud Sync between iOS and Android on the local worker (realtime, switching, the offer and the default), iCloud Sync screens on iOS and Google Drive Sync on Android through a local fake Drive, including two Android users as two devices.
- [Badges](./badges.md) covers the profile overlay's badges section, the Badges screen and badge sheet, earning a badge live (a celebration after the User's own action, or the Home "New badge" card otherwise) and the history summary, takeovers one at a time (ADR 0021), the Show badges switch, a buddy's badges and badge alerts, and the onboarding and update reveal pages.
- [Account and recovery key](./account.md) covers Settings → Account, showing and using a recovery key, Set Up Another Device and Sign In with QR Code (the QR handoff between two phones), WitnessWork Backup and restoring it, and Tools → Account.
- [Scribe AI](./scribe.md) covers the Home orb, Quick Action and menu bar entry points, typing and voice, review cards, Add and Undo with store read-backs, usage, History, paper pages, and `__WW_DEV__.scribe` with its on-device fake or the real model on the local worker.
- [Pet Companion](./pet.md) covers the Home prompt, the pet picker (adopt and Change Pet), the Home card's hearts, pats, rubs, trick and wake, and `__WW_DEV__.pet` for faking life states and hidden moments to record every animation.

Not mapped yet: territories, mileage, routine, sharedContacts, supporter route planning, saved contact views, the supporter pause offer, and Settings → About and Advanced. Map one with `maintain-verification-skill` before relying on this index for it.
