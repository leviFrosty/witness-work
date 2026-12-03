# Analytics journeys

App and feature code use `analytics` from `@/lib/analytics`. Its scalar-property
contract (`capture`, `screen`, `reset`) is independent of the SDK. Missing
configuration or provider errors must never block startup or user actions.

## Event budget and retention policy

Permanent events must answer a concrete question about activation, Supporter
conversion, completion of a core workflow, meaningful feature adoption, or an
actionable failure. Register their names in
[`analyticsEvents.ts`](../src/lib/analyticsEvents.ts); `analytics.capture` accepts
only that union, and the provider rejects any other usage event before ingestion.
The registry is the complete current business-event catalog. Review added names
and properties in the same change as the feature and document the product
question here. Prefer one successful outcome to a separate event for every click,
intermediate step, preference, or background success.

The October 2026 reduction retains 123 business event types and removes 133 (a count from that date; later features have added events, so the current total is higher).
Generic menu actions, navigation/keyboard/sidebar interactions, search/FAQ actions,
cosmetic preferences, repetitive background maintenance, duplicate notification
routing, and speculative paywall experiments have no permanent event. The
exception is two capped Help Center health events (`help_center_search_completed`,
`help_center_refreshed`), which measure the reach of the website-backed Help
Center rather than each search or open. Data
creation outcomes remain; ordinary Contact, Visit, Plan, and mileage edits no
longer send separate update events. Time Entry edits/deletes remain because they
measure changes to the app's core recorded service activity.

Usage requires `appVariant: production`, development mode off, and hydrated
analytics consent. Beta, development, and missing/unknown variants do not ingest
usage, including restored queues. Feature flag requests and surveys retain
their independent behavior, and crash reporting has its own switch (see
[Error tracking](#error-tracking)). This is enforced in `before_send`,
queue restoration, and every delivery/retry attempt. SDK `$set`, `$identify`,
`Application Updated`, `Application Opened`, `Application Backgrounded`, and other unregistered
automatic events are discarded. Touch/text autocapture stays off. Session replay
is the web's alone, masked, and sampled (see [Session replay on the web](#session-replay-on-the-web)).

The November 2026 trim followed October's 1.19M events against a 1M monthly
allowance. It stopped sending `Application Opened`, `onboarding_step_viewed`,
Home's `$screen` and rollout-gate `$feature_flag_called`, and capped the
high-volume events in the table below. Versions before it still send the old
events, so the PostHog transformation
[Drop retired high-volume events](https://us.posthog.com/project/492895/pipeline)
drops them (and the native iOS SDK's `$rageclick`) at ingestion, where they
don't count toward the allowance. The native SDK's rage-click detector is now
off as well (`patches/@posthog__react-native-plugin@2.5.2.patch`): it walked the
view hierarchy on the main thread at every tap, about 30 ms on the first one,
for an event we discard. Carry the patch forward when the plugin is upgraded. When you retire another event, add it there
too; disable the transformation to ingest them again.

Every event carries `app_platform`: `ios`, `android` or `web` (ADR 0037 §9).
The web sends the same events as the phones. Filter on `app_platform` before comparing
iOS and Android: on the web the SDK's `$os_name` is the browser's system, so a
phone browser reports iOS or Android, and `$app_version` is unset.
`app_platform` came with the web and was first released after 1.46.0. Events
from 1.46.0 and earlier don't have it, so break those down by `$os` (`iOS`,
`iPadOS`, `Android`) instead.

| Event                                              | Retained frequency / interpretation                                                                                                                                                                                                                          |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `$screen`                                          | Once per UTC day per route; daily reach of each screen, not navigation counts. Home (`Dashboard`) is never sent: it opens with the app, so `Application Became Active` already counts it.                                                                    |
| `Application Installed`                            | Installation signal. `Application Opened` is no longer sent (November 2026): cold launches, background ones included, were 17% of all events and `Application Became Active` already gives daily reach.                                                      |
| `Application Became Active`                        | Once per UTC day per anonymous installation; daily active reach, not foreground count.                                                                                                                                                                       |
| `app_launch_timed`                                 | Once a week per installation. `launch_ms` (React Native start to first screen) and `js_ms` (bundle start to first screen) measure real-world launch speed across releases. Launches that start in the background are skipped.                                |
| `onboarding_checklist_viewed`                      | Once a week per installation; weekly reach of the Home checklist, with `item_count` and `all_done`.                                                                                                                                                          |
| `pet_room_changed`                                 | Once per session for each `part` and `from`; which parts of the room people change, not every option they try on the way.                                                                                                                                    |
| `supporter_nudge_viewed`, `backup_reminder_viewed` | Once per UTC day and bounded source/variant context. Measure daily reach.                                                                                                                                                                                    |
| `pointer_hover_detected`                           | Once per UTC day; daily reach of trackpad, mouse, or Pencil hover users.                                                                                                                                                                                     |
| `timer_action_completed`                           | `action: started` only, once per session and `source` (`home`, `plan_details`). Measures timer adoption, not pauses/resets or exact timer-start counts.                                                                                                      |
| `buddies_opened`                                   | Once per session and source.                                                                                                                                                                                                                                 |
| `badges_opened`                                    | Once per session and source; reach of the Badges screen, not repeat visits.                                                                                                                                                                                  |
| `buddy_badges_opened`                              | Once per session; reach of a buddy's collection, not repeat visits.                                                                                                                                                                                          |
| `buddy_pet_room_viewed`                            | Once per session; reach of buddies' pet rooms, not repeat visits.                                                                                                                                                                                            |
| `contacts_filter_added`                            | Once per session and kind (`variant`); reach of each Sort & Filter filter, not every filter added.                                                                                                                                                           |
| `contacts_staleness_chip_applied`                  | Once per session, group (`variant`) and surface (`source`); reach of the Contacts quick filters, not every tap.                                                                                                                                              |
| `map_group_opened`                                 | Once per session; reach of the Map's grouped pins, not every tap.                                                                                                                                                                                            |
| `map_contact_details_opened`                       | Once per session; reach of opening a Contact's details inside the wide Map's contact panel, not every open.                                                                                                                                                  |
| `map_unavailable`                                  | Once per session and `reason`; how many web Users can't see the map, not every map that opens without one.                                                                                                                                                   |
| `contacts_suggested_contact_opened`                | Once per session and section (`variant`); reach of the Suggested sections, not every Contact opened.                                                                                                                                                         |
| `buddies_push_registration`                        | Once per UTC day for each outcome/reason; recovery and distinct failures remain visible.                                                                                                                                                                     |
| `icloud_restore_probe_result`                      | Once per session for each status/source; automatic repeated probes are suppressed.                                                                                                                                                                           |
| `saved_view_applied`                               | Once per session and surface (`source`); reach of Saved View switching, not how often people switch.                                                                                                                                                         |
| `schedule_year_view_opened`                        | Once per session and way in (`source`); reach of the Schedule's Year view, not every zoom.                                                                                                                                                                   |
| `recovery_key_viewed`                              | Once per session; reach of the recovery key, not repeat views.                                                                                                                                                                                               |
| `account_backup_failed`                            | Once per UTC day and reason; which failures affect people, not how often a phone retries.                                                                                                                                                                    |
| `account_session_failed`                           | Once per UTC day and reason; which devices can't open an account session, not how often one retries.                                                                                                                                                         |
| `web_storage_failed`                               | Once per UTC day and reason; which browsers can't save, not how often one retries.                                                                                                                                                                           |
| `web_update_prompted`                              | Once per session; how many tabs fall behind, not how often the prompt returns after being closed.                                                                                                                                                            |
| `web_install_banner_shown`                         | Once per session; reach of the Install App banner, not every reload.                                                                                                                                                                                         |
| `cloud_sync_photos_storage_full`                   | Once per UTC day per device; how many devices meet a full account's photo storage, not how many photos fail.                                                                                                                                                 |
| `photo_storage_viewed`                             | Once per session; reach of the Photo Storage screen, not every visit.                                                                                                                                                                                        |
| `photo_storage_upsell_shown`                       | Once per UTC day per `source` and `status`; reach of the almost-full card, not every visit to Settings.                                                                                                                                                      |
| `cloud_sync_photo_transfer_failed`                 | Once per UTC day, `source` and `reason`; which photo failures affect people, not how often a phone retries.                                                                                                                                                  |
| `platform_sync_sealing_waiting`                    | Once per UTC day and `reason`; how many devices wait to seal their iCloud or Google Drive folder, and on what, not every read.                                                                                                                               |
| `platform_sync_sealing_failed`                     | Once per UTC day and `reason` (the step); which sealing failures affect people, not how often a device retries.                                                                                                                                              |
| `device_storage_full`                              | Once per UTC day; how many devices run out of storage, not how often writes fail.                                                                                                                                                                            |
| `update_required_shown`                            | Once per session and source; reach of Update Required, not every return to the foreground.                                                                                                                                                                   |
| `help_center_search_completed`                     | Once per session per source and outcome; reach of the search service and of searches that find nothing, not every search.                                                                                                                                    |
| `settings_search_completed`                        | Once per session per outcome; reach of settings search and of searches that find nothing, not every search.                                                                                                                                                  |
| `app_info_copied`                                  | Once per session per item; reach of App Info's copy actions, not every copy.                                                                                                                                                                                 |
| `notification_settings_opened`                     | Once per session; reach of Settings → Notifications. Compare with the reminder `_changed` events to see whether a single page gets more people to turn reminders on.                                                                                         |
| `mileage_person_filter_used`                       | Once per session; reach of the Mileage screen's person filter on Shared Cars, not every switch.                                                                                                                                                              |
| `help_center_refreshed`                            | Once per UTC day per outcome and reason; whether new Help Center content reaches devices, not every open.                                                                                                                                                    |
| `shared_car_sync_failed`                           | Once per UTC day and reason; which Shared Car failures reach people, not how often a phone retries.                                                                                                                                                          |
| `territory_sync_failed`                            | Once per UTC day and reason; which shared territory failures reach people, not how often a phone retries.                                                                                                                                                    |
| `territory_door_recorded`                          | Once per UTC day; how many people record doors each day, not how many doors.                                                                                                                                                                                 |
| Supporter gate, purchase, and core outcome events  | Every meaningful occurrence; placement visits and `gate_flow_id` attribution remain intact.                                                                                                                                                                  |
| `$feature_flag_called`                             | Only for flags whose reach is a product question (`exposureReportedFlags` in `analyticsEvents.ts`; today `announcement`), once per UTC day and flag/value. Rollout gates such as `buddies` send nothing; add an experiment's flag to the list while it runs. |

[`analyticsFrequency.ts`](../src/lib/analyticsFrequency.ts) persists only the UTC
day and bounded event/context keys in a separate MMKV store; it stores no identity
or private payloads. Daily caps survive app restarts. Session caps are in memory.
Resetting the anonymous identity clears both. A storage failure falls back to the
in-memory daily cap. Caps are applied at capture, never reapplied during retries.

Changed impression frequencies affect denominators: nudge/checklist insights now
measure daily reach, and screen insights measure session reach. Do not compare raw
event counts across this rollout without accounting for the change. Locked
Supporter placement impressions deliberately remain once per visible visit.

## Privacy and user choice

Event properties are structural: bounded sources, feature/variant keys, counts,
booleans, and error codes. Never send names, notes, imported text, addresses,
coordinates, contact/Visit IDs, share tokens, URLs, or raw exception messages.
(Web session replay's `$snapshot` events carry the page's address with its query,
hash and ids removed; see [Session replay on the web](#session-replay-on-the-web).)
Screens send route names and the previous route only, never route parameters.
Diagnostics use `errorTracking` from `@/lib/errorTracking`.

Features that call ww-api disclose that traffic in their own Help Center
entries; it is not analytics. Route planning, for example, sends the stops'
coordinates and the account id to ww-api, which passes only the coordinates to
HERE and stores neither (see the Help Center's route planning privacy answer).

The provider uses `personProfiles: never`; the adapter has no `identify`, and
account/RevenueCat IDs are never usage identities. The SDK's random on-device
identifier supports sessions and stable rollouts. Do not add identify/alias/group
or person updates; put bounded breakdowns on the outcome event instead.

No event gets a location. The app's client is created with `disableGeoip`, and
`before_send` and every delivered batch (queues saved by older versions
included) set `$geoip_disable: true`, so PostHog adds no country, city or
coordinates. The web replay client sets it on each `$snapshot` too; posthog-js
has no client setting for it (its `ip` option does nothing). The project also
discards client IP data.

On upgrade, `AnonymousPostHog.setupBootstrap` clears legacy identified state
before startup requests, rotates linked identifiers, and drops that legacy queue,
including diagnostics/surveys which may carry the account ID. App-version metadata
and survey history survive. Anonymous installations keep their identifiers on
later launches; their queued events are pruned by the current retention policy.
Every delivered batch also scrubs share links and removes launch URLs. The web
entry removes the checkout's ids from the address before analytics loads, and
every delivered batch also removes checkout parameters (ids and return markers) from URL-looking
properties (top-level, `$set`/`$set_once`, autocaptured links) and cuts
checkout URLs to their origin.

`analyticsEnabled` (default on, per device, not synced) controls usage only.
`analyticsConsent.ts` publishes the preference at module load, after hydration,
and on changes into the store-free policy module; the gate starts closed.
Withdrawal synchronously resets the random identifier and prunes pending usage;
a rapid off/on cannot revive it on a network retry. Survey history and
app-version metadata survive. The SDK's `DeviceId` is reset too: flag requests
send it as `$device_id`, so keeping it would link the requests before an opt-out
to those after (the next one is taken from the new anonymous id). Flag requests
remain outside the usage switch. An HTTP request already underway cannot be recalled. The switch lives in Settings → Privacy and is explained in onboarding.
Keep copy accurate: structural analytics exist, and intentional survey text or
opt-in diagnostic attachments are exceptions described below.

## Feature flags and experiments

`useInitializeFeatureFlags` fetches flags without reporting exposure. It keeps
flags closed when unavailable and never restores visibility from stale SDK cache.
`useFeatureFlag` uses boolean rollouts; `useFeatureFlagValue` exposes boolean or
string values for multivariate experiences. The loader subscribes to SDK flag updates, including identity-reset reloads,
while rejecting cached values from failed, partial, or quota-limited refreshes.
Those failures close the gates until a successful evaluation. A request already
in flight when identity resets can briefly publish its earlier assignment before
the SDK reload for the new identity completes. Only a
consuming hook with a loaded value for the current anonymous identity asks the SDK to report `$feature_flag_called`, and only for a flag in `exposureReportedFlags` (rollout gates are read on every launch and answer nothing); repeated reads of the same
flag/value are deduplicated by the SDK and capped to daily reach across launches. The read is checked against the rendered
variant before reporting. Consent and the production gate apply to
exposure events, while flag requests and visibility remain available when usage
is disabled. These are evaluated readers, not proof someone tapped the feature.

Read experimental flags at the experience boundary. Use a retained completion
outcome as the primary metric; add a bounded variant property only when needed.
Additional micro-interactions require an active experiment, a named question,
and an expiry/removal plan. The audit found no active PostHog experiments, so
speculative tier/billing/price/options/legal-link paywall events were removed.

## Core workflows and feature adoption

| Product question                                                | Retained events / context                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Are people recording meaningful service activity?               | `time_entry_created`, `time_entry_updated`, `time_entry_deleted`, `contact_created`, `visit_created`, `plan_created`, `service_history_saved`. Counts and bounded workflow sources only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Do people log time and plan from a day without leaving it?      | `time_entry_created`, `time_entry_updated`, and `time_entry_deleted` with `source: day_sheet` when the entry is saved from the time form inside a day's sheet (a day on Schedule, Home's This Week, or Progress' All Days), versus `source: time_entry_form` on the Add Time screen. These, and the `time_report_row` delete and `time_report_row_menu` Type change, carry `entry_mode`: `hours`, or `checkbox` for a 0h 0m shared-in-ministry marker. Before October 2026 the form and the row sent no `entry_mode`. `plan_created` with `source: day_sheet` from the Plan form inside a day's sheet, versus `source: plan_form` on the Plan screen. A day's inline form expanded full screen saves from the Add Time or Plan screen, so it sends `source: time_entry_form` or `source: plan_form`. Opening, folding, or expanding the forms, resizing, or closing the sheet sends nothing.                                                     |
| Are follow-ups completed or rescheduled?                        | `follow_up_card_completed`, `follow_up_dismissed`, `follow_up_rescheduled`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Does Log Visit make logging faster?                             | `visit_created` with `source: quick_action`, `picked_from` (`nearby`, `followUpsDue`, `recent`, `all`, `search`, or `new_contact`), `nearby_shown`, and `not_at_home`. `log_visit_dismissed` (`step`: `pick_contact` or `choose_outcome`) when the + menu's Log Visit closes without logging or continuing to a form; abandoning that Visit Form isn't counted. `log_visit_location_answered` (`granted`) after its Show contacts near you prompt. No coordinates, distances, names, or search text are sent.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Does carrying Bible Study forward help the report?              | `visit_created.bible_study_prefilled`: the new Visit's Bible Study switch started on because the Contact's last real conversation (not a Not at Home) was a Bible Study. With `bible_study`, a prefilled switch saved off shows how often people turn it off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Where do people log Not at Home in one tap?                     | `visit_created` with `not_at_home: true` and `source`: `quick_action` (Log Visit), `follow_up_card` (Home's Follow-up card), `contact_details` (Contact Details' Not at Home button), or `visit_details` (the Not at Home button on a due or missed follow-up in a visit's details sheet). Each logs right away with an Undo toast; Undo sends nothing. A Not at Home saved from the Visit Form (e.g. a Contact's menu in the Contacts list) has no `source`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Is the scheduling assistant useful?                             | `assistant_preview_opened`, recommendation accepted/dismissed/undone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Are publisher settings and year rollover used?                  | `role_period_set`, `hours_logging_changed`, `time_rollover_apply_requested`, `time_rollover_undone`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Do Kingdom Publishers want to log hours?                        | `hours_logging_changed` (`enabled`; `source`: `onboarding` for the setup question, `tray` for the one-time question in the notifications tray, `settings` for Log my hours in Settings → Profile). Each answer sends one event; in the tray, No Thanks, dismissing it, or Clear All sends `enabled: false`. Compare `enabled: true` by `source` with Kingdom Publisher onboardings (`onboarding_step_completed` with `step_id: publisherType` and `publisher_role: publisher`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Does starting the timer from a Plan lead to timer use?          | `timer_action_completed` with `source: plan_details` (Start timer on today's Plan), against `home`. `timer_action_failed` carries the same `source`. No Plan details or timer values.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Do reminders to log planned time work?                          | `unlogged_day_reminders_changed` (`enabled`); `notification_opened` with `kind: unloggedDay`, then `time_entry_created` from the Add Time it opens.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Do month-start reminders get reports submitted?                 | `month_report_reminder_changed` (`enabled`; `source`: `settings` for Settings → Notifications, or `report_offer` for the one-time offer on the report screen after a report is sent, where dismissing it sends `enabled: false`) when Remind Me to Submit My Report is switched. Taps on the reminder arrive as `notification_opened` with `kind: monthReport`; compare with the `service_report_exported` that follows. Never the month, time logged, or report content.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Does inviting people to plan next week lead to planning?        | `week_plan_reminder_changed` (`enabled`) when Remind Me to Plan Next Week is switched in Settings → Notifications. Taps on a fired reminder arrive as `notification_opened` with `kind: weekPlan`; compare with the `plan_created` and accepted Assistant recommendations that follow. Never the chosen day or time, dates, or Plan details.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Do streaks keep people planning and keeping their plans?        | `streak_milestone_reached` (`count`, `kind`: `plans` \| `months`; `after_action`: whether the User's own action just reached it, so it got the full celebration rather than the chip's flare, ADR 0021) once per device when the streak reaches a celebrated milestone (3, 5, 10, 15, 20, 25, 30, 40, 50, then every 25 for Plans; every month from 3 for months), not on every kept day. `streak_details_opened` (`kind`; `ending`: whether the chip showed a countdown) when the Home streak chip opens its popover, to see whether people look at their streak's details and buddies' streaks. `streak_reminders_changed` (`enabled`) when Streak Reminders is switched. `streaks_setting_changed` (`enabled`) when Show streak is switched in Features → Streaks & Badges; while it's off, milestones send nothing. Taps on a fired reminder arrive as `notification_opened` with `kind: streak`. Never dates, Plan details, or time logged. |
| Do people plan hours without a set time?                        | `plan_created.time_mode`: `hours` for no set time (Anytime) or `span` for a start and end time. Never the time itself.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Do people copy a week of plans forward?                         | `plans_copied_from_last_week` (`count`: `1`, `2-3`, `4-6`, or `7+` Day Plans added) when Copy Last Week’s Plans in a day’s menu adds at least one copy. Copying nothing and Undo send nothing. Never dates, times, titles, places, notes, or Types.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Do new Plans save with the length they start with?              | `plan_created.duration_prefilled`: the new Plan opened with the length of the User's last new Plan (2 hours before the first) and saved without changing it. `false` when the length was changed, or came from a Duplicate or Plan the Same Time. Never the length itself.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Do people want reminders for recurring Plans?                   | `plan_created.reminder_enabled` with `plan_kind: recurring`; taps on a fired one arrive as `notification_opened` with `kind: plan`. Never the reminder time or Plan details.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Are reports exported?                                           | `service_report_export_requested`, `service_report_exported`, `service_report_export_dismissed`, with `source` (`report_screen` or `context_menu`) and `report_month` (`previous`, `current` for a report sent before its month is over, or `other`). Home points at last month's report while it's unsent, so watch `current` shrink early in a month. Share-sheet resolution has platform limitations; it is not proof of submission. Android reports every share as `service_report_exported`, even a dismissed sheet, so an Android share doesn't mark the month sent. Hourglass and NW Publisher opened while the device is offline mark the month sent only if the User answers "Mark as Sent" when they come back; `service_report_handoff_confirmed` records the answer (`method`, `source`, `report_month`, `sent`).                                                                                                                    |
| Are reports marked sent or not sent by hand?                    | `service_report_marked_not_sent` when Mark as Not Sent undoes a month marked sent by an export or Already Submitted, and `service_report_marked_sent` when Mark as Sent records one (a report sent another way, or shared from Android, where Share doesn't mark it). Both carry `source` (`report_screen` for the report's Mark as Sent / Undo link, `context_menu` for a month's menu) and `months_ago` (0 for this month, 1 for last month). Never the month's contents.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Do people report all their credit instead of the capped amount? | `report_full_credit_changed` (`enabled`) when Report All Credit is switched in Settings → Profile. Compare with full-time Users who have credit over their limit. Never hours or credit amounts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Are new features adopted?                                       | Timer start/failure, Buddies open/pairings by platform (`buddy_paired`)/same-time planning/plan invites/invitation answers/customization, `custom_field_created` (`scope`: `contact` or `conversation`), `visit_created.custom_field_count`, `visit_field_suggestion_used` (`position`: the tapped suggestion's place, 1–5; `filtered`: something was typed first; never the value), calendar connection/disconnection/failure, and map permission results.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Do buddies use Ask to Join, and does it lead to joint Plans?    | `buddy_join_requested` and `buddy_join_request_withdrawn` (`source`: `buddy_plans_for_day` \| `buddy_detail`), `buddy_join_request_answered` (`action`: `invited` \| `not_now`; `invited` when Invite adds the buddy to the Plan, `not_now` for Not Now, dismiss, or Clear All), `buddy_join_request_notifications_changed` (`scope`: `all` \| `buddy`, `enabled`), `buddy_invite_overlap_resolved` (`choice`: `replace` \| `keep_both`; `includes_recurring`: whether a recurring Plan's instance overlapped). Never names, relay ids, or Plan dates and times.                                                                                                                                                                                                                                                                                                                                                                                 |
| Do people filter Contacts by last visit?                        | `contacts_staleness_chip_applied` (`variant`: `month`, `week`, `recent`, or `never`; `source`: `list` or `map`) when a Contacts chip turns on that group, above the list or over the map. Once per session per group and surface; clearing a chip sends nothing. Dragging chips into a new order is a cosmetic preference and sends nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Which Contacts filters do people use?                           | `contacts_filter_added` (`variant`: the filter kind, such as `hasFollowUp`, `noFollowUp`, `followUpOverdue`, `pinStaleness`, `name`, or `customField`) when Sort & Filter adds a filter. Once per session per kind; editing or removing a filter sends nothing. Never filter values, custom field ids, or which Contacts match. The Next follow-up sort shows up as `sort: nextFollowUp` on `saved_view_created`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Do people open Contacts from the Suggested sections?            | `contacts_suggested_contact_opened` (`variant`: `nearby`, `followUpsDue`, `recent`, `beenAWhile`, or `other` for the rest of the list under Other Contacts; `nearby_shown`: whether Nearby was on the list) when a Contact is opened from the Contacts list while the Suggested sort shows its sections (no search). Once per session per section; Select mode taps send nothing. Comparing `variant` shows whether the sections are used ahead of the rest, `beenAWhile` whether people reconnect before they go quiet, and `nearby_shown` how often location makes Nearby available. Never coordinates, distances, addresses, or which Contact.                                                                                                                                                                                                                                                                                                |
| Do people put imported Contacts on the map?                     | `map_find_contacts_result` when a run of the Map's Find contacts row ends: `outcome` (`completed`, `cancelled` when stopped or the Map was left, `offline`), `count` (Contacts looked up) and `found` (Contacts that got a pin), each bucketed `0`, `1`, `2-5`, `6-20`, `21-50` or `51+`. Never addresses or Contact ids.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Can web Users see the map?                                      | `map_unavailable` (web only; once per session and reason) when a map shows "Map unavailable" in its place: `reason` (`unconfigured` before ww-api has a MapKit JS key, `signedOut`, `offline`, `busy`, or `failed` when the maps frame didn't come up or MapKit refused). Nothing about where the map was or what it showed. The map events above carry `app_platform: web` there, like every event.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Do the Map's pin cards help?                                    | `map_card_detail_changed` (`detail`: `nextVisit`, `lastVisit`, `followUpTopic`, `nameOnly`, or `field` for any Contact Field, never its name; `source`: `settings` for Settings → Map or `map` for the Map's layer menu) when what pin cards show changes; `map_due_lens_applied` (once per session) when the due chip narrows the map to Contacts due; `map_group_opened` (once per session; `count` bucketed `2`, `3-5`, `6+`) when a pin grouping Contacts at one place opens its list.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Do people open Contacts from the Map's panel?                   | `map_contact_details_opened` (once per session, no properties) when the selected Contact's card in the wide Map's contact panel opens their details in the panel. Phones and narrow windows still open the Contact Details screen, which `$screen` already counts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Do people permanently delete Contacts?                          | `contact_deleted` (`count`: Contacts deleted at once) when a Delete Permanently confirmation is accepted from a Contact's menu, Contact Details, or Select mode. Archiving, Archive Instead, and deletes from Recover Contacts send nothing. Never names or which Contact.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Are Saved Views adopted and used?                               | `saved_view_created` (`filter_count`, `sort`, `view_count`) and `saved_view_applied` (`view_count`; `source`: `list` or `map` for the chip row it was picked from; once per session and surface). Updating, renaming, reordering (including dragging a chip) and deleting a view are ordinary edits and send nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Is mileage used and exported?                                   | Tracking changed, vehicle/trip/fuel added, data deleted, report exported/export failed. `mileage_vehicle_added` carries `premade_fuel` (`gasoline`, `diesel` or `electric`, whatever the fuel has been renamed to; absent for the User's own fuel or none), which answers whether the premade fuels are what people set a car up with. It also carries `edited_fuel_price` (the User changed the chosen fuel's price on Add Car), which answers whether the premade prices are close enough to keep. `mileage_fuel_added` carries `priced_per_kwh`. Low-value row actions, unit preferences, and edits are dropped.                                                                                                                                                                                                                                                                                                                              |
| Which time controls do people use?                              | `duration_input` on `time_entry_created` and `time_entry_updated` from the form: `preset` (0.5–3 h presets), `stepper` (− / + in 15 minutes), `exact` (the hours and minutes wheels), `plan` (Use on the day's planned time, on the Add Time screen) for whichever set the time last, or `prefilled` when the time it opened with was kept (a timer, a Plan, an edit). `date_input` on the same events says how the day was chosen: `day` (one of the recent days on the Add Time screen), `calendar` (the calendar behind the date), or `kept` when the day it opened with was kept; a day's sheet always sends `kept`. Before November 2026 there was no `plan` and no `date_input`. Watch and Siri entries send neither.                                                                                                                                                                                                                      |
| Do people fix a day's time, or log more, from Add Time?         | `time_entry_updated` and `time_entry_deleted` with `source: add_time_day_entry` when the entry was opened from the day's entries listed under the days on the Add Time screen (tapped and saved or deleted in the form, or deleted by touching and holding its row). `time_entry_add_another` when Add Another is tapped on the toast that follows an entry added on the Add Time screen; it reopens Add Time on the same day, so the next `time_entry_created` counts the entry. No properties. Opening or closing an entry without saving sends nothing.                                                                                                                                                                                                                                                                                                                                                                                       |
| Are formatted notes and note photos used?                       | `has_note`, `has_formatting` (the note has formatting, lists, labeled links or photos) and `note_photos` (how many) on `visit_created`, `time_entry_created` and `time_entry_updated` from the form, `plan_created` and `mileage_trip_added`. `note_photo_added` (`surface`: `visit`, `time_entry`, `plan` or `trip`; `count`; `source`: `picker`, or on the web `paste` or `drop`) when photos are added in the note editor, and `note_photo_failed` (`surface`) when one couldn't be saved. Never the note's text, links or photos.                                                                                                                                                                                                                                                                                                                                                                                                            |
| Can people with limited photo access pick photos?               | `photo_picker_limited_closed` when the iOS picker for limited photo access closes: `surface` (`avatar`, `note`, `scribe_photo` or `scribe_paper`), `outcome` (`picked` or `cancelled`), `count` (photos picked), `managed` (the User opened Manage to change which photos are shared) and `failed` (a picked photo couldn't be loaded). Never the photos or their dates.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Do people lock the app with Face ID or Touch ID?                | `app_lock_changed` (`enabled`; `method`: `faceId`, `touchId`, `passcode`, `biometrics` on Android, or `passkey` on the web; `require_after`: seconds away before it asks again, `0`, `60`, `300`, or `900`; never `0` on the web) when Settings → Security's switch is confirmed or its Require delay changes, and once when the web turns its lock off because the account has no passkey left. Unlocks aren't sent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

Existing structural properties and sources remain on retained events. No saved
content, record identifiers, appointment dates, or exception text is attached.
Saved View `sort` is a built-in sort key or just `customField`; the events never
carry view names, filter values, or custom field ids.
Buddies and Scribe AI are rollout-gated; iCloud features retain their iOS
availability rules, and Calendar Sync is available on iOS and Android.

## Onboarding and activation

Use `onboarding_started` / `onboarding_resumed`, `onboarding_step_completed`,
`onboarding_step_skipped`, and `onboarding_completed`. A step was reached when the
one before it completed or was skipped (`next_step_id`), so there is no separate
viewed event.
Break down by stable `step_id`, since conditional steps change numeric positions.
Back/jump/button micro-interactions and hero-animation skipping are dropped.
A skipped step can also complete: completion means advancing, not filling every
optional field.
`pickUpWhereLeftOff` (Welcome back) sends `onboarding_step_skipped` only from
I'm new here. `importRecords` sends it only from Skip; once something has been
imported there, the button reads Continue and sends just
`onboarding_step_completed`. `elapsed_ms` includes background time and time on other screens.

Stable step IDs, in order: `hero`, `featureTour`, `pickUpWhereLeftOff`,
`publisherType`, `hoursLogging`, `pioneerDate`, `planMonth`, `dataProtection`,
`importRecords`, `cloudSync`, `buddies`, `passkeys`, `notifications`, `calendarSync`, `defaultNav`,
`onboardingBackfill`, `profileSetup`, `founderNote`. The flow introduces the app
before it asks for anything, asks for the name last, and ends on the founder
note. `intentPicker` and `yourPlanPreview` were retired in October 2026 when
`planMonth` replaced them. `privacyFirst` and `badges` were retired in October
2026 when their content moved into `featureTour`; `profileSetup` moved from
after `publisherType` to the end, and `founderNote` from after `hero` to the
very end. `defaultExportMethod` was retired in October 2026: the report method
defaults to NW Publisher and is chosen above Submit on the report screen. Its
`onboarding_step_completed` events carried `selected_option`. Compare funnels
across these changes by step, not position.

`featureTour` is a paged tour of the app, shown right after `hero`. Its question
is whether showing the features first keeps people in setup, and how much of it
they watch. Leaving it sends `onboarding_tour_closed` with `method` (`finished`
from the last page, `skipped`, or `back` to the welcome), `pages_viewed`,
`page_count`, `last_page` (one of the page ids `track`, `contacts`, `plan`,
`report` or `more`), and `elapsed_ms`. Skip also sends
`onboarding_step_skipped`. Individual page views are not captured. The tour went
from up to 11 pages to 5 in November 2026, and `buddies`, `badges`, `calendar`,
`watch`, `siri` and `privacy` stopped being pages, so `page_count` and
`pages_viewed` are not comparable across that change.

`hoursLogging` only appears for the Kingdom Publisher, added in October 2026. Its
question is how many Kingdom Publishers want to log hours when asked up front,
rather than finding Log my hours in Settings. Continue stays off until they
pick; `onboarding_step_completed` carries `selected_option`: `yes` or `no`, and
the answer also sends `hours_logging_changed` with `source: onboarding`.

`planMonth` only appears for publishers who log hours and have a monthly goal.
Its question is whether hands-on planning lands: adding the plan sends
`assistant_recommendation_accepted` with `source: onboarding`, `shape`,
`plan_count`, `past_plan_count`, `edited_day_count`, `service_day_count`,
`reaches_goal`, and `reminder_enabled`. The plan covers the whole month, so
`past_plan_count` counts plans on days already gone, which tells how often
people join late in the month. `edited_day_count` counts days changed by hand
with the day slider; `shape` is `manual` when every plan was added by hand. "I'll plan later"
sends `onboarding_step_skipped`. Divide accepted by completed plus skipped for
the step. Exclude `source: onboarding` when measuring the Schedule Assistant.

`cloudSync` only appears where Cloud Sync will turn itself on once setup ends
(a new install, or a Supporter, with Cloud Sync offered and the device not
already syncing), added in November 2026. It tells the User Cloud Sync is on and
lets them turn it off before anything syncs. Its question is how many new
Users opt out. `onboarding_step_completed` carries `selected_option`: `on` or
`off`. Off records the choice the way Settings does, so no
`cloud_sync_default_outcome` follows; with `on`, compare against that event's
outcomes after onboarding.

`buddies` only appears where Buddies is available (builds with the Keychain
module, or a signed-in browser). Its question is whether introducing Buddies
during setup leads people to invite a buddy, and what gets in the way. The
name comes at the end of setup, so a buddy invite without one first asks for it
on the step and reports `name_required` only if the invite still fails. Its
`onboarding_step_completed` carries `selected_option`: `invited` when the step
created a Buddies Invite (the share sheet opened), else `skipped`; Continue
without inviting also sends `onboarding_step_skipped`. Each invite attempt sends
`onboarding_buddies_invite_result` with `status`: `shared` (the share sheet
completed), `dismissed`, or `error` with a bounded `reason` (`name_required`,
`limit`, `offline`, `disabled`, `suspended`, `rate_limited`, `unverified`,
`verify_later`, `update`, or `error`). No links, invite ids, or names are sent.
The same Buddies failure reasons (`buddiesFailureReason`) are on
`buddies_push_registration` and `buddies_tray_sync_failed`: `unverified` means
this device can't be verified, so it has no account session and Buddies sends
nothing (ADR 0027); `verify_later`, that verifying it failed for now; `update`,
that ww-api needs a newer app. The step leaves itself out on a device that can
never be verified.

`passkeys` only appears on phones that make passkeys, once the account exists and
has none, added with the web launch. Its question is whether offering Save a
Passkey during setup leads to one. The flow reaching it sends
`passkey_onboarding_shown` ([Passkeys](#passkeys)); adding sends `passkey_added`
with `source: onboarding`, and Not Now sends `onboarding_step_skipped` with
`step_id: passkeys`. Divide `passkey_added` by `passkey_onboarding_shown`.

Notification permission request/result, import availability/skip, and backfill
completion distinguish friction from deliberate choices. `completion_method` is
`guided`, `icloud_restore`, `backup_restore`, `account_backup` (the account's
backup or Cloud Sync brought the records back after a QR or recovery-key
sign-in), or `cloud_sync` (a browser that just signed in pulled the account's
Cloud Sync data). Measure onboarding drop-off over an observation window that
allows resumption.

The Home checklist is meant to be finished in the first week: plan a day of
service, log time (Regular Publishers without Hours Logging check off the
month), add a return visit, and log time on 3 different days. The last step is
left out for those Regular Publishers, since they share once a month, so
`onboarding_checklist_viewed` carries `item_count` (3 or 4). Until October 2026
the last step was "send your first report", which couldn't finish before the
month ended; compare completion rates across that change by app version. Its
question is which step people stall on, and whether finishing early comes with
coming back in week 2. Each step that gets done while the checklist is mounted sends
`onboarding_checklist_item_completed` with `item` (`setMonthlyGoal` for the
plan step, `logFirstMinute`, `addFirstContact`, `logThreeDays`), `method`
(`auto` when the app detected it, `manual` when ticked by hand), and
`days_since_install` (`0`, `1`, `2_3`, `4_7`, `8_14`, `15_30`, `over_30`, or
`unknown`). Steps already done when the checklist mounts aren't sent again, and
unticking sends nothing. View, completed, and dismissed (`all_done`) stay;
individual manual checkbox toggles beyond completion are dropped.

## Imports and backups

Filter by `import_type` (`notes`, `paper`, `mytime`, `icloud`, `google_drive`, `cloud_sync`, `backup_json`, `other_phone`, `passkey`, `recovery_key`) and `source`. Onboarding splits restoring from importing. Welcome back (step id `pickUpWhereLeftOff`, reached from "I already use WitnessWork", or from Get started when Cloud Sync has the account's records) restores an existing account: `onboarding_welcome_back_viewed` sends `account_on_device` (the account key is already on the phone) and `icloud_available`. With the account on the phone it checks Cloud Sync: `icloud_restore_probe_result` with `source: welcome_back` and `import_type: cloud_sync` reports `found`, `none`, `incomplete`, `offline`, `unavailable` or `no_account`, and a restore sends `import_completed` with `import_type: cloud_sync` and `mode` `auto` (on its own) or `manual` (Restore & keep in sync), then `onboarding_completed` with `completion_method: cloud_sync`. Without it, the sign-in choices send `import_type_selected` with `passkey`, `other_phone` or `recovery_key`. "I'm new here" sends `onboarding_step_skipped` with `step_id: pickUpWhereLeftOff`. Bring in your records (step id `importRecords`, in setup after Data Protection) imports into a new account: it sends `onboarding_import_options_viewed` (`notes_available`, `paper_available`), and Skip sends `onboarding_step_skipped` with `step_id: importRecords`. `other_phone` is onboarding's From your other phone, which opens Sign In with QR Code; the handoff events below follow it. `passkey` is Sign in with a passkey; the `passkey_sign_in_*` events follow it. `notes` and `paper` are onboarding choices that open [Scribe AI](#scribe-ai), which sends its own events, not `import_*` ones.
Retain type selection, start, preview readiness, completion, failure, cancellation,
stop, and undo. Intermediate file selection, commit start, retry/reset clicks,
preview edits, prompt toggles, and warning openings are dropped.

| Flow                   | Outcomes                                                                                                                                                                                                                                                                                |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MyTime / cloud restore | `import_completed` with the import type (`icloud` on iOS, `google_drive` on Android).                                                                                                                                                                                                   |
| JSON restore           | `backup_imported`; started/cancelled/failed uses `import_type: backup_json`. `import_failed` `error_code: invalid_file` means the JSON held no WitnessWork store (another app's file; stage `validate_file`) or its stores couldn't be read (stage `restore`). Locked files: see below. |
| JSON export            | `backup_export_started` (Create Backup tapped, the protection sheet opens) → `backup_exported`, or `backup_export_failed`, or `backup_export_cancelled` (sheet closed). File-created and share-sheet-requested stages are dropped.                                                      |
| Backup reminder        | View (daily reach), clicked, dismissed; reminder preference events are dropped.                                                                                                                                                                                                         |
| iCloud photo consent   | `icloud_restore_images_prompted`, requested, skipped; replace confirmation remains.                                                                                                                                                                                                     |

Backup files are locked (docs/backup-files.md). `backup_exported`,
`backup_export_failed` and `backup_export_cancelled` carry `protection`:
`account` or `password`, the choice on the sheet when it ended (absent on
failures before the sheet). `backup_export_failed` at stage `lock` means
locking failed, before the share sheet. `backup_imported` carries `protection`:
`none` (an unlocked file from an older version), `account` or `password`.
Restoring a locked file adds stage `unlock`: `import_cancelled` there means the
person closed the password sheet, and `import_failed` there has `error_code`
`no_account_key` (an account file on a device with no account key),
`wrong_account` (another account's file), `newer_version` or `invalid_file`.
`backup_imported` and that `import_cancelled` add `wrong_passwords`, how many
wrong passwords were tried, when there were any. Only the count is sent, never a
password.

JSON restore `import_failed` at stage `restore` with `error_code: newer_version`
means a newer app version wrote the file, so nothing was restored. When some
records couldn't be read and the rest were restored, `backup_imported` adds
`dropped_records`, how many were left out. Only the count is sent.

MyTime `import_failed` at stage `parse` with `error_code: invalid_file` adds
`file_kind`, what the picked file looks like from its first bytes: `sqlite` (a
database without MyTime's tables, or one SQLite couldn't read), `zip`, `pdf`,
`bplist` (a binary property list), `json`, `text`, `empty`, or `unknown`
(another binary format, or the file couldn't be read). It shows which wrong
files people pick, so the guidance can name them. Only the kind is sent, never
the file's name or contents.

The onboarding chooser's `import_type_selected` uses `import_type: passkey`
(Sign in with a passkey, where the phone makes passkeys), `other_phone`, `notes` or
`paper`, and `onboarding_import_options_viewed` adds `paper_available`. Both
choices open Scribe AI's conversation, so their messages carry
`entry: onboarding` on `scribe_turn_started`. Settings → Import Data lists the
same options and sends `import_type_selected` with `source: settings` (its
messages carry `entry: settings`); there `icloud` or `google_drive` means the
person opened Device Sync.

Export/restore retains
bounded `entry_point` (`settings`, `backup_reminder`, or `import_data`), failure stage/error code,
wall-clock elapsed time, and `destination` (`share_sheet`, or `download` on the web).
`backup_exported` means Expo's sharing call resolved
(or, on the web, the browser download started); `outcome: unknown` covers both sharing and cancellation and
cannot establish that a backup was saved. Reminder dismissal snoozes without changing `lastBackupDate`.

Restore probe status is `probing`, `found`, `noBackup`, `unavailable`, or
`incomplete`; each distinct status survives the session cap. Photo consent does
not establish that photos downloaded. No file paths, filenames, or contents are
usage properties.

## Scribe AI

Scribe AI (ADR 0032) is a conversation: the User speaks, types, scans notes or
reads paper pages, Scribe AI answers or proposes changes as review cards, and
nothing is written until Add. The questions are whether people reach it, whether
a turn ends in something useful, how often they keep what it proposes, and
whether the usage limits get in the way. Every property is a bounded value or a
count. No message, transcript, answer, name, address, note, Ref, tool argument
or record id is ever sent, and neither are recordings, photos or page images.
ww-api logs its own per-step metering, cache writes, billed cost and the gap
between turns (`api_scribe_step`) without a person profile; see [`scribe-ai-protocol.md` → Logging and privacy](./scribe-ai-protocol.md#logging-and-privacy).

| Event                        | When / properties                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Question                                                                                      |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `scribe_entry_tapped`        | An entry point opened Scribe AI. `entry`: `home_orb` (Home's Quick Actions orb), `plus_sheet` (the + sheet's Speak an update, Type an update on the web), or `menu_bar` (File → Speak an update in the iPad menu bar). `state`: `available`, `limited` (a usage window is full; the conversation opens on the limit card), `offline` (the no-internet explainer opened instead), `blocked` (the conversation opens on the blocked message), or `voice_unsupported` (no on-device speech, which includes every tap on the web; the conversation opens with the keyboard).                                                                                                                                                                                                                                                                                                                           | Which entry points do people use, and how often does the tap land somewhere other than voice? |
| `scribe_turn_started`        | A message was sent. `entry`: where the conversation was opened from (the entries above, plus `onboarding`, `history`, `conversation` for a later message, and `say_a_change`). `input`: `voice`, `keyboard`, `photo` (scanned notes) or `paper` (read pages). `turn`: `1`, `2`, `3-5` or `6+` in this conversation. `pending_proposal`: the message was sent while review cards were still waiting (a correction).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | How do people talk to it, and how long do conversations run?                                  |
| `scribe_turn_finished`       | A turn ended. `outcome`: `proposal` (review cards), `answer` (text only), `error`, `stopped` (Stop), or `limit`. `steps`, `read_calls`, `write_calls`, `invalid_calls` (tool calls the device rejected). `error_code`: a stable code such as `network`, `timeout`, `too_much`, `couldnt_finish`, `rate_limited`, `model_error`, `device_ineligible`, `attestation_unavailable`, `suspended` or `update_required`, else null. `error_stage`, only when `error_code` is `network`: where the turn lost its connection. `offline` (the device reported no connection), `session_timeout` (opening the account session, App Attest included, timed out), `session` (opening it failed for another network reason), `no_response` (the step stream never answered), `dropped` (the stream answered, then dropped and ran out of resends), or `unknown`. `duration`: `<5s`, `5-15s`, `15-30s` or `30s+`. | Does a turn end in something useful, and how long does it take?                               |
| `scribe_proposal_resolved`   | A set of review cards was decided. `outcome`: `applied`, `partially_applied` (some cards were skipped because their record changed or went missing), `dismissed`, `superseded` (a correction replaced it), or `failed`. `cards`, `applied_cards`, `deselected_cards` (unchecked before Add), `choice_cards` ("Which Maria?" cards), `consent_cards` (cards that asked the User to confirm a new householder agreed to be kept, in data protection mode). `kinds`: the effect kinds on the cards, sorted and comma-separated (`contact.create`, `plan.create`, `time.create`, `time.update`, `time.delete`, …). `tainted`: the turn read text someone wrote (notes), which reviews more carefully.                                                                                                                                                                                                  | How often do people keep what Scribe AI proposes, and what do they uncheck?                   |
| `scribe_undo`                | Undo ran. `source`: `toast`, `history`, or `conversation` (the Undo link on an added Proposal in its conversation). `target`: `scribe` or `legacy_import` (a Notes Import from before Scribe AI, under History → Earlier imports). `result`: `undone`, `partially_undone` (records changed since were kept) or `nothing_to_undo`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | How often is an Add a mistake?                                                                |
| `scribe_limit_reached`       | A turn or page read hit a full usage window (once per batch of pages). `plan`: `free` or `supporter`. `window`: `session` or `weekly` (`monthly` for a free account before 1.47.0).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Are the limits sized right for each plan?                                                     |
| `scribe_context_full`        | The conversation neared or reached its length budget. `state`: `near_full` (the banner) or `full` (the composer is replaced by New conversation). Once per conversation per state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Do conversations run long enough to need starting over?                                       |
| `scribe_capture_finished`    | A voice recording, notes scan or paper batch ended. `input`: `voice`, `photo` or `paper`. `outcome`: `done`, `cap` (the 3-minute voice cap), `interrupted` (a call or leaving the app; what was heard waits in the composer), `typed` (Type instead while listening; what was heard waits in the composer), `discarded` (for paper, the conversation closed while pages were read), `empty`, or `error`. Voice adds a `duration` bucket and the recognizer `engine`; paper adds `pages` and `retry`. `error_code` is a stable code or null. When paper pages are left unread for a reason that can pass (no connection, a busy or unavailable service, a model error), the event adds `retry_offered: true` and the app keeps those pages for Try again; each Try again sends its own event with `retry: true` and `pages` it read again.                                                          | Does capture work on both platforms, and why does it fail?                                    |
| `scribe_voice_minimized`     | The voice sheet over a conversation was pulled down (or the space above it tapped) while listening, shrinking it to a small orb over the conversation. Once per recording.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Do people want to read the conversation while they talk?                                      |
| `scribe_memory_saved`        | Scribe AI changed its memory in the background, in one kept step of a turn. `added`, `changed`, `removed`: how many notes it saved, never their text. `fill`: how full the memory is afterwards, `<25%`, `25-50%`, `50-75%` or `75%+` of its 1,500 characters.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Does Scribe AI remember things people tell it, and does memory fill up?                       |
| `scribe_memory_managed`      | The User changed the memory in Settings → Scribe AI memory. `action`: `edited` (once per edit, when the field loses focus), `cleared`, `turned_off` or `turned_on`. `fill`: how full the memory is after an edit, and before clearing or turning it off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Do people trust what Scribe AI keeps, or do they correct, clear or turn it off?               |
| `scribe_setting_changed`     | Scribe AI was turned on or off with the switch in Settings → Scribe AI. `enabled`: whether it's on now. Off hides every entry point and stops Scribe AI's status checks. Turning it on where this device hasn't agreed to the Terms of Use sends this only once they're accepted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Do people turn Scribe AI off, and do they come back to it?                                    |
| `scribe_privacy_viewed`      | How Scribe AI handles data was shown. `surface`: `settings` (Zero Data Retention's Learn more). Until November 2026 it was also sent with `first_open`, for a step after the Terms of Use that is now part of them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Do people look into how Scribe AI handles their data, and does it come before turning it off? |
| `scribe_terms_resolved`      | The Terms of Use sheet for Scribe AI ended. It opens once a device, before anything is first sent to Scribe AI from any entry (the orb, the + sheet, the menu bar, onboarding, Read Notes in a territory), and when turning Scribe AI on in Settings before agreeing. `surface`: `first_open` or `settings`. `outcome`: `accepted` or `dismissed` (closed without agreeing: Scribe AI stays on and asks again next time; from Settings it stays off). `via` says how a dismissal happened, and is null for `accepted`: `swipe` (pulled down), `backdrop` (tapped above the sheet) or `system` (Android Back, the web's Escape, or VoiceOver's escape gesture). Events before November 2026 have no `via`. To tell a reflex from a decision, read `via` with how long the step was open: the `$screen` event for `ScribeConsent` comes just before.                                                 | Do people agree to the terms, or put Scribe AI off?                                           |
| `scribe_usage_viewed`        | Usage was shown. `surface`: `conversation` (the meter in the conversation header, once per visit), `territory_notes` (the meter in Add Results From Notes' header, once per visit) or `settings` (Settings → Scribe AI usage, once per visit). `plan`, `limited`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Do people check their usage, and do they do it when they're limited?                          |
| `scribe_upsell_tapped`       | Become a Supporter was tapped. `surface`: `limit_reached` (the limit card) or `usage` (Settings → Scribe AI usage). The Paywall then opens with `source` `scribe_limit_reached` or `scribe_usage`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Does reaching a limit lead to supporting?                                                     |
| `scribe_supporter_rechecked` | Check again was tapped where this device is a Supporter but ww-api metered the account as free (the limit card or Settings → Scribe AI usage). `supporter`: whether ww-api answered Supporter after linking again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | How often does a Supporter's status fail to reach the server, and does linking again fix it?  |
| `quick_actions_tile_tapped`  | A tile in Home's Quick Actions section was tapped. `tile`: `time` (Add Time), `visit` (Log Visit, shown in place of Time when the publisher doesn't log hours), `contact`, or `plan`. The orb in the same section sends `scribe_entry_tapped` with `entry: home_orb`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Do the Quick Actions tiles earn their place on Home next to the orb?                          |

Scribe AI runs on the account session (ADR 0027): a device that can't be
verified sees the blocked message, and its turns end with `error_code`
`device_ineligible`, `attestation_unavailable` or `suspended`. Break the events
down by `app_platform` to compare iOS, Android and the web (`$os` for 1.46.0
and earlier, which don't send `app_platform`), especially
`scribe_capture_finished` for voice. Typing a draft, editing captured text,
checking or unchecking a card, and picking a choice chip send nothing; their
effect shows up in `scribe_proposal_resolved`.

Notes Import's `notes_import_*` events stopped with Scribe AI (October 2026).
Compare adoption across the change with `scribe_turn_started` against
`notes_import_submitted`, and `scribe_proposal_resolved` (`applied`) against
`notes_import_accepted`.

## Paywall and Supporter

Use `paywall_viewed` for rendered entry and its `source`/`feature` for attribution.
The preceding navigation-intent event `paywall_opened` is removed. Nudge and
feature-gate view/click/dismiss events retain the earlier funnel. Nudge visibility
changes record permanent hiding. Daily nudge impressions measure daily reach,
while clicks/dismissals remain uncapped. Nudge view/click/dismiss carry
`variant: standard | early` — whether the user qualified through long tenure or
the early heavy-use path. Compare the two
paths' click-through and purchase rates before changing either threshold.

Quiet Supporter notes after a moment of value open the paywall with `source`
`onboarding_checklist` (notifications tray item listed once the Home "Get started"
checklist is completed) or
`onboarding_mytime_import` (MyTime import success during setup). They have no
impression event; measure them from `paywall_viewed` and purchases by source.

Retain purchase start/completion/cancellation/failure, offering failure, restore
start/success/empty/failure, and `paywall_closed`. Keep `tier` to distinguish tips
from Supporter access, with final billing/product choice on purchase events.
Intermediate tier, billing, price, expansion, FAQ, and legal-link clicks are
removed. Closing the app is not a navigation-close event. A completed purchase
is a client RevenueCat result, not a renewal/refund or revenue ledger.

`paywall_offerings_failed` carries `trigger`: `initial` (the paywall opened),
`retry` (Try Again), `foreground` or `reconnect` (automatic retries while the
paywall shows no prices). `paywall_offerings_empty` fires when a load succeeds
with no packages at all (a store or dashboard configuration problem), with the
same `trigger`. Compare failures by trigger to see whether users recover.

### Web purchases

The web sells through RevenueCat's hosted checkout (`docs/web-purchases.md`).
Its paywall sends the same `paywall_viewed`, `paywall_closed` and offering
events, with `platform: web`, but not the store purchase
or restore events. Events never carry the app user id, a checkout link or an
email.

| Event                                | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `supporter_web_checkout_opened`      | Buy left for the hosted checkout. The same properties as `supporter_purchase_started`: `tier`, `billing`, `product_id`, `package_id`, `price`, `currency`, `source`, `feature` and any gate attribution. Checkout can still be abandoned; compare with `supporter_web_purchase_returned`.                                                                                                                                                                                                                                                                                                                                           |
| `supporter_web_purchase_returned`    | The return page finished checking. `tier` (the confirmed tier, else the address's, or `unknown` when it named none), `outcome` (`confirmed`, `pending` after its retries, `other_customer` when checkout came back for another customer, `signed_out` when this browser has no account session, `not_found` when the address named no tier and customer info shows no purchase), `return_kind` (`returned`: checkout's `app_user_id` came back; `forwarded`: the web entry forwarded the return from another origin, which drops the id; `direct`: neither, as when the page is opened by hand) and `retry` (the User chose Retry). |
| `supporter_web_region_notice_viewed` | The paywall showed the notice in place of web prices, because the web doesn't sell in the visitor's country or province. `source` and any gate attribution.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `supporter_web_coming_soon_viewed`   | The paywall said web purchases are coming, in place of web prices, because this build has no RevenueCat Billing key or Web Purchase Links yet. `source` and any gate attribution.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

### Supporter feature conversions

All `IsSupporter` placements use the same ordered journey:

| Stage                  | Event                            | Meaning                                                                                                                                           |
| ---------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Visible locked feature | `supporter_feature_gate_viewed`  | At least half of the gate's header is visible in the window and its nearest scroll/popover viewport, on a focused screen while the app is active. |
| Feature tap            | `supporter_feature_gate_clicked` | The locked feature was tapped.                                                                                                                    |
| Supporter sheet        | `supporter_gate_viewed`          | The educational sheet opened. This existing event is a sheet view, not a feature impression.                                                      |
| Sheet action           | `supporter_gate_clicked`         | The sheet's support action was tapped.                                                                                                            |
| Paywall                | `paywall_viewed`                 | The paywall rendered with `source: feature_gate`.                                                                                                 |
| Checkout               | `supporter_purchase_started`     | A purchase was requested; filter `tier: supporter`.                                                                                               |
| Conversion             | `supporter_purchase_completed`   | The purchase succeeded with `tier: supporter` and `source: feature_gate`.                                                                         |

These events carry `feature`, `source_screen` (the originating route name),
`gate_surface`, `gate_placement` (`feature / source_screen / gate_surface`), and
`gate_flow_id`. The same attribution accompanies sheet dismissal, paywall
interaction and close, offering failures, purchase cancellation/failure, and
restore outcomes. It stays attached to the paywall route, so later screens do
not overwrite the original screen. Direct paywall entry has no gate attribution.

| Feature             | `gate_surface`       | Placement                                                                 |
| ------------------- | -------------------- | ------------------------------------------------------------------------- |
| `customAccentColor` | `accent_color`       | Accent picker in `PreferencesPersonalization`.                            |
| `customAccentColor` | `avatar_background`  | Avatar picker, attributed to the route hosting it.                        |
| `customAccentColor` | `contact_background` | Contact background editor, attributed to the route hosting it.            |
| `customAppIcon`     | `app_icon`           | Icon picker in `PreferencesAppIcon` (iOS only).                           |
| `routePlanning`     | `today_route`        | Supporter card in place of Find Shortest Route on `TodayRoute` (preview). |
| `buddyColor`        | `buddy_color`        | Color picker on a buddy's detail screen (`Buddy`).                        |

Impressions are sent once per visible placement visit. Scrolling or rerendering
does not repeat them; returning focus starts a new visit. A tap before the first
visibility measurement records the impression first. Supporters and other users
who already have access do not produce locked-feature impressions. Visibility
is sampled every 500 ms until the first impression, then sampling stops.

`gate_flow_id` is a random, temporary visit identifier carried from impression
through checkout. It is never persisted, used as identity, or linked to an
account. It prevents a purchase from being credited to every feature previously
seen. Only route names and bounded feature/placement keys describe the origin;
no contact IDs, names, entered text, or route parameters are sent.

The [Supporter feature conversions dashboard](https://us.posthog.com/project/492895/dashboard/2165410)
contains rankings by feature, source screen, and placement; a feature-wide
ranking; an ordered visibility-to-purchase funnel; and a legacy tap-to-purchase
funnel. The rankings sort by view-to-purchase rate descending, then purchaser
count and viewer count. Compare the audience counts alongside view-to-purchase,
tap-to-purchase, and checkout-to-purchase rates before choosing a placement.

The [ranking SQL](analytics/supporter-feature-conversions.sql) is a custom
definition; the governed metric catalog was consulted and had no matching
metric. It counts unique anonymous app installations, requires all seven steps
in order on the same `gate_flow_id` within seven days of the impression, and
filters to production builds with development mode off and emulator status
false. Tips, restores, and unrelated purchases do not count as conversions.
The dashboard defaults to the last 30 days and its date filters apply to every
stage; recent views can still convert, and a purchase outside the selected dates
is excluded. Installations can appear in more than one placement row; do not
sum those rows. The feature-wide ranking deduplicates across placements.

Visibility and screen attribution begin with this instrumentation release; old
events cannot reconstruct them. The legacy chart uses the existing events and
same-feature breakdown, with approximate attribution because they lack
`gate_flow_id`. Its denominator is taps, so compare it with the new
tap-to-purchase rate, not the view-to-purchase rate. Analytics opt-out and device
identity resets still apply; these are installation counts, not cross-device
person counts or a billing ledger.

### Supporter subscription management

Manage Subscription (Settings → Manage subscription, or the active card in the
Paywall's Your donations) shows the subscription's status with Change plan and
Cancel support. A Supporter Pause is offered only after Cancel support is
tapped, as "One last thing" before the store's own cancel screen (ADR 0016).
That step also offers the optional lapse feedback survey (ADR 0013).
The events answer how many Supporters reach the intercept, how many pause
rather than continue to the store, which pause length they choose, and why a
pause isn't offered.

| Event                           | Meaning                                                                                                                                                                                                                                              |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `supporter_manage_viewed`       | The sheet opened, once per open after the store product loads. `state` (`renewing`, `ending`, `paused`, `none`), `will_renew`, `pause_options` (count), `pause_unavailable_reason` (or null), `product_lookup_failed`.                               |
| `supporter_cancel_tapped`       | Cancel support was tapped. `state`; `pause_offered`: true when One last thing showed pause options (or a retry when they failed to load); `survey_offered`: true when it offered the feedback survey. With both false it went straight to the store. |
| `supporter_pause_started`       | An App Store pause length was tapped; `months` is 1, 3, or 6.                                                                                                                                                                                        |
| `supporter_pause_completed`     | The App Store accepted the free promotional offer.                                                                                                                                                                                                   |
| `supporter_pause_cancelled`     | The App Store purchase sheet was dismissed.                                                                                                                                                                                                          |
| `supporter_pause_failed`        | The offer couldn't be signed or redeemed; `error_code` and `offline`.                                                                                                                                                                                |
| `supporter_manage_store_opened` | The store's subscription management opened. `intent`: `manage` is Change plan (or Manage when renewal is off, and on the web), `cancel` is Cancel support with no pause to offer or Continue to cancel, `pause` is Android's Pause in Google Play.   |

All carry `source` (`paywall`, `settings`), `billing` (`monthly`, `annual`,
`other`), and `store`. `supporter_manage_store_opened` records intent only:
cancelling, changing the amount, and Google Play pauses happen in the store, so
their outcomes come from RevenueCat, as does whether paused Supporters resume
paying. No prices, product identifiers, or dates are sent.

## iCloud Sync and recovery

Android's Google Drive Sync (ADR 0019) sends the same `icloud_sync_*`,
`icloud_restore_*`, and `icloud_account_changed` events from the same code;
split them by `app_platform` (the web runs Cloud Sync through the same engine). On Android, `icloud_sync_upload_failed`
means Google storage is full, and `icloud_account_changed` means a different
Google Account was connected. Drive adds three events of its own:

| Event                          | Interpretation                                                                                                                                                                                                                                                                   |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `google_drive_connect_outcome` | A user tried to connect Google Drive. `source` (`settings`, `onboarding`, `reconnect`), `outcome` (`connected`, `canceled`, `scopeDenied`, `network`, `misconfigured`, `unavailable`, `unknown`), and `switch_account`. `misconfigured` means no OAuth client matches the build. |
| `google_drive_access_lost`     | Google stopped granting Drive access silently (revoked or expired), so sync waits for Reconnect. Once per loss.                                                                                                                                                                  |
| `google_drive_disconnected`    | The user disconnected Google Drive in Settings. Turning sync off with it also sends `icloud_sync_enabled_changed` (`source: google_drive_disconnect`).                                                                                                                           |

No account ids, emails, or hashes are sent.

Retain committed enable/disable transitions (`icloud_sync_enabled_changed`) and
bounded `source`: settings, supporter default, onboarding restore, or tray (Cloud Sync turned on from the tray's offer on a device whose sync was off).
`supporter_default` is the name of any automatic enable for a device that never
chose; since ADR 0040 it includes new installs that aren't Supporters, and no
longer any install from before sync was free (those turn it on from the tray,
`source: tray`).
`icloud_sync_paused` (its only `source` was `supporter_lapse`) is no longer
sent: Supporter status doesn't pause sync. The `iCloudSync` feature and its `icloud_sync` gate
surface are gone from the `supporter_gate_*` events, and
`icloud_restore_replace_confirmed` no longer carries `merge_offered` (Merge is
always offered).
Unchanged values, hydration, and developer resets do not emit transitions.
`icloud_sync_enable_deferred` keeps the bounded incomplete-read reason;
upload failed/recovered and account-changed outcomes remain.

First-enable viewed/chosen/outcome/dismissed describes conflict resolution. Manual
sync and reset retain started/outcome; reset adoption remains.
`icloud_sync_manual_outcome` has `outcome` `completed`, `failed`, `offline` (the
OS reported no connection, so nothing was tried), `needs_reconnect` (Android,
Google Drive needs the user again) or `paused` (Cloud Sync's server switch is off
or the account isn't entitled, checked again first; nothing failed); a failure carries the transport's
`error_code` (`network`, `rate-limited`, `server-error` (Cloud Sync's server
failed), `storage-full`, `unauthorized`, `not-found`, `unknown`, or `none`). It
answers how often "Sync now" fails, and why. `icloud_restore_probe_result` has
`status: offline` when onboarding couldn't reach the cloud to look for a backup.
Image toggle/outcome, automatic enable outcome, cloud photo removal, and device
remove/failure remain. Device list views, generic sync notices, and
resolution-link clicks are removed. A local manual-sync completion does not
prove Apple's cloud replication finished. No device IDs/names, filenames,
records, or payloads are included.

### Sealing iCloud and Google Drive sync

iCloud and Google Drive folders switch to end-to-end encrypted ("sealed") files
once every recent device in them can read them (ADR 0067). `transport` is
`icloud` or `google-drive` on each event. No names, ids or keys are sent.

| Event                             | Interpretation                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `platform_sync_sealing_waiting`   | The folder is still plaintext and this device can't switch it yet. At most once a day a device for each `reason`: `switch` (the remote switch, `sync:platform-sealing`, is off or unread), `key` (this device has no account key yet), or `devices`. `update_devices`, `other_account_devices` and `no_key_devices` count the recent devices holding it: on an old build, on another WitnessWork account, or without an account key. |
| `platform_sync_sealing_started`   | This device started switching its folder: its file is sealed and about to be read back.                                                                                                                                                                                                                                                                                                                                              |
| `platform_sync_sealing_completed` | The switch finished: the sealed file read back and checked out, and the folder is sealed. `started` minus `completed` and `failed` shows switches cut short (the app closed).                                                                                                                                                                                                                                                        |
| `platform_sync_sealing_failed`    | A step of the switch failed and the plaintext file stayed. At most once a day a device for each `reason`: `seal`, `write`, `verify` or `delete`. `code`: the transport's error (`network`, `storage-full`, …, else `unknown`).                                                                                                                                                                                                       |
| `platform_sync_photos_sealed`     | A photo pass moved plaintext photos into sealed ones. `sealed` and `failed` count this pass; `remaining`: `0`, `<100` or `100+` still to move.                                                                                                                                                                                                                                                                                       |

They answer how fast folders switch, how many wait on old builds or a second
account, and whether any step fails in the field. Pause new switches with KV
`sync:platform-sealing` `off` if `failed` rises.

### Cloud Sync

Cloud Sync (ADR 0030) runs on the same engine, so it sends the same
`icloud_sync_*` events; split them by the device's option with the events
below. Each device syncs through one option: Cloud Sync, iCloud/Google Drive
(`platform`), or `off`.

| Event                              | Interpretation                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cloud_sync_default_outcome`       | A device that never chose a sync option tried Cloud Sync as its default. `outcome`: `seed`, `pull`, `conflict` (it asks Merge or Replace; the web merges), `incomplete`, `unavailable`, `not_entitled`, `disabled`, `no_session`, or `failed`; on the web also `merge_incomplete` after `conflict`, when the merge's read or write didn't finish (sync stays on and finishes it).                                                                                                          |
| `cloud_sync_option_changed`        | A switch finished. `from` and `to` (`cloud`, `platform`, `off`), and `source` (`settings`, `offer`, `tray`, `tools`, `account_request`).                                                                                                                                                                                                                                                                                                                                                   |
| `cloud_sync_switch_failed`         | A switch couldn't happen and nothing changed. `from`, `to`, `source`, and `reason` (`not_entitled`, `disabled`, `no_session`, `unavailable`, `incomplete`, `offline`, `account_changed`).                                                                                                                                                                                                                                                                                                  |
| `cloud_sync_tray_offer_shown`      | The notifications tray showed the one-time Cloud Sync offer to an install from before sync was free (ADR 0040 §4). Once per device. `supporter`: whether it was the Supporter thank-you.                                                                                                                                                                                                                                                                                                   |
| `cloud_sync_tray_offer_answered`   | The User answered that offer. `choice`: `turn_on` (each tap; the switch's outcome follows as `cloud_sync_option_changed` or `cloud_sync_switch_failed` with `source: tray`, and a failed tap leaves the offer up, so a device can send more than one) or `dismiss`. `supporter` as above.                                                                                                                                                                                                  |
| `cloud_sync_offer_answered`        | A device on iCloud/Google Drive answered the one-time offer to switch. `choice`: `switch` or `dismiss`.                                                                                                                                                                                                                                                                                                                                                                                    |
| `cloud_sync_account_changed`       | The server account behind Cloud Sync changed (a QR code or recovery key to another account), so sync stopped and the device decides again. `source` (the identity check's trigger) and `sync_was_enabled`.                                                                                                                                                                                                                                                                                 |
| `cloud_sync_photos_storage_full`   | A photo didn't upload because the account's Cloud Sync photo storage is full (ADR 0040 §6). At most once a day a device. `photos`: the account's photo count, `<100`, `<1000` or `1000+`.                                                                                                                                                                                                                                                                                                  |
| `cloud_sync_photo_transfer_failed` | A Cloud Sync photo didn't upload or download, for a reason other than a full account or being offline. At most once a day a device for each `source` and `reason`. `source`: `upload` or `download`; `reason`: the transport's class (`too-large`, `server-error`, `rate-limited`, `unauthorized`, `not-found`, `unknown`).                                                                                                                                                                |
| `photo_storage_upsell_shown`       | A free account's Cloud Sync photo storage is past 90% and the "Photo Storage Is Almost Full" card showed (ADR 0062). At most once a day a device for each `source` and `status`. `source`: `settings` (top of Settings) or `sync` (Settings → Sync, above Photo Storage); `status`: `almost_full` or `full`. Taps open the paywall with `source` `photo_storage_settings` or `photo_storage_sync` and `feature` `photo_storage`, so compare with `paywall_viewed` and purchases by source. |
| `photo_storage_upsell_dismissed`   | The User closed the almost-full card at the top of Settings with its ✕ (ADR 0062). `status`: `almost_full` or `full`, the state it hid. It stays hidden until storage turns full (an `almost_full` dismissal) or until usage drops under 90% and climbs back. The card in Settings → Sync can't be dismissed.                                                                                                                                                                              |
| `optimize_photo_storage_changed`   | The User turned Optimize Photo Storage on or off (ADR 0062), offered past 90% of photo storage, in Settings → Sync's Photo Storage section. `enabled`; `full`: whether storage was full at the time. Answers whether people at the limit pick the free option over supporting.                                                                                                                                                                                                             |

They answer how many devices use each option, whether the default and the offer
move devices to Cloud Sync, and why switches fail. No account ids, slot ids,
device names, or records are sent.

#### The Cloud Sync request

A browser signed in to an account whose phones aren't on Cloud Sync asks them
to switch (ADR 0040 §5). These answer whether phones answer the request, why
they can't, and where people stop on the web's screen. A phone sends at most one
event per request (and one per retry that fails for now), and the screen one per
state, so volume stays near one per sign-in.

| Event                         | Interpretation                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cloud_sync_request_answered` | A phone acted on the account's request. `outcome`: `switched` (with `from`: `platform` or `off`), `already_on` (it was on Cloud Sync), or `failed` with `from`, `reason` (a switch failure reason, `failed` when the switch threw, or `chose_other` when the User moved it elsewhere meanwhile) and `final` (it stops for this request; otherwise it tries again at the next status read: launch, foreground, or opening Sync settings). |
| `cloud_sync_web_gate_state`   | The web's Cloud Sync screen reached a state (sent on every change, so a state that flips back sends again): `state` is `ready` (it goes on), `turnOn`, `waiting`, or `updatePhone`.                                                                                                                                                                                                                                                      |
| `cloud_sync_web_gate_action`  | A tap on that screen. `action`: `turn_on`, with `outcome` (`requested` or `failed`, and as `reason` the server code when it's `snake_case` of at most 32 characters (else `other`), the network failure, or `unknown`), or `sign_out`, with the `state` it was in (`null` before the first read).                                                                                                                                        |

No account ids, slot ids, request times, or app versions are sent.

#### Data Protection Mode on other devices

When Data Protection Mode is turned on or off on one device, the User's other
syncing devices ask to follow (ADR 0068). These answer whether people follow
the account's choice or keep a device out of it, and whether the door-record
deletion stops them. A device sends at most one pair per change of the
account's choice.

| Event                             | Interpretation                                                                                                                                                                                                                    |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `data_protection_follow_shown`    | The prompt opened. `change`: `on` or `off`, the account's new choice.                                                                                                                                                             |
| `data_protection_follow_answered` | The User answered it. `change` as above; `outcome`: `followed` or `opted_out`; `step`: `prompt` (answered on the prompt) or `door_records` (said yes, then declined deleting house-by-house records, which keeps the device out). |

No account ids, device names, or times are sent.

## Calendar Sync and notification badges

Calendar Sync is available on iOS and Android. The onboarding `calendarSync` step
requires a build with the native calendar module. `onboarding_calendar_setup_result` answers
whether **Add to Calendar** connects successfully, uses another publishing device,
or fails: `status` is `connected`, `elsewhere`, or `error` with a bounded
`error_key`. Skip records `onboarding_step_skipped` with `step_id: calendarSync`.
Successful setup also records `calendar_connected` (`created`: boolean).
The one-time `calendar_sync` tray invitation retains setup behavior; outcomes use
`calendar_connected` / `calendar_sync_failed`, without separate tray click events.
`calendar_disconnected` records local disconnect (`removed_events`: boolean;
`source`: `settings`, `tray` for the paused notification's Turn Off,
`onboarding` for Skip after a failed setup, or `tools` when developer tools
generate mock data, reset, or clear calendar events).
`calendar_sync_failed` includes bounded `error_key` and `background`: boolean.
The generic errors (`calendarConnectionError`, `calendarConnectionErrorAndroid`,
`calendarCreateError`) add `native_code`, the code the calendar module reported
(for a failed create, the cause behind it): `CALENDAR_UNAVAILABLE` (an iCloud or
calendar operation failed without a code of its own), `CALENDAR_BUSY`,
`CALENDAR_JOURNAL`, `CALENDAR_DEVICE_UNKNOWN`, `CALENDAR_STATE_CHANGED`,
`CALENDAR_INVALID_URL`, `CALENDAR_CREATE_FAILED` (the account refused the new
calendar), or `other`. `calendarNoSourceError` means setup, or Choose a calendar
in Calendar Sync settings, found no account that can hold a new calendar (iCloud
Calendars off) and, for Choose a calendar, no existing calendar to use either.
Recovery attempts add `recovery` to `calendar_sync_failed` (the retry failed
too) and `calendar_connected` (setup succeeded on the retry): `try_again` when
the user tapped **Try Again**, or `open_settings` when the app retried by itself
after the user allowed calendar access in Settings and came back, or came back to
Calendar Sync settings while it showed `calendarNoSourceError`. Compare them
to first failures (no `recovery`) to see whether people get past an error. A
successful retry that only updates an already connected calendar sends no event.
Android uses the same events (break them down by `app_platform`); it never
reports `elsewhere`. Its `calendar_connected` adds `local_calendar`: boolean, true
for a calendar stored only on the device, to show how many people publish to a
calendar their other devices can't see. Android's permission and generic errors
use `calendarPermissionErrorAndroid` and `calendarConnectionErrorAndroid`, so the
denied-permission share of Android setups is countable.
No destination/account names, device IDs, appointment dates, or calendar contents
are sent. Background publication, draft options, and generic tray actions remain
outside permanent usage coverage.

On iOS the app icon badge shows the tray's unread count. Badge updates send no
events of their own.

## Pointer input

`pointer_hover_detected` answers whether enough people use a trackpad, mouse, or
Apple Pencil hover (iPad, or a mouse on Android) to justify pointer-specific
work. It is sent the first time a pointer hovers a control, capped to once per
UTC day, with `input` (`pointer` or `stylus`). Individual hovers, tooltips, and
chart readouts are not captured.

## Help Center

The Help Center's answers come from the website (ADR 0033). These answer whether
the search service finds answers people's own words miss, and whether new
content reaches devices.

| Event                          | When                                                                                                                           | Properties                                                                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `help_center_search_completed` | A search settled: the search service answered or failed for the typed query. Once per session for each `source` and `outcome`. | `source: remote \| local` (`local`: offline, slow, an error, or nothing the device shows), `outcome: results \| no_results`. |
| `help_center_refreshed`        | Opening the Help Center checked the website for new content. Once per UTC day for each `outcome` and `reason`.                 | `outcome: updated \| unchanged \| failed`, `reason` when failed: `offline \| http \| invalid \| storage`.                    |

Never the query, the answers opened, or URLs. Individual keystrokes, opened
answers and copies are not captured.

## Settings search

Settings has a search field that jumps to a page or a setting. These answer
whether people use it, and whether it misses the words they type.

| Event                       | When                                                                                                                                       | Properties                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| `settings_search_completed` | A result was opened (`opened`), or a search with no results stayed unchanged for 1.5 seconds (`no_results`). Once per session per outcome. | `outcome: opened \| no_results`. |

Never the query or the setting opened.

## Labs

Settings → Labs lists new features people can turn on before they're
finished (ADR 0061). This answers which labs people opt into, and which ones
they turn off again.

| Event         | When                            | Properties                       |
| ------------- | ------------------------------- | -------------------------------- |
| `lab_toggled` | Someone flipped a lab's switch. | `lab` (the lab's id), `enabled`. |

Production only, like every event, so Beta's on-by-default labs send nothing.

## App Info

Settings → About → App Info lists the app, update, system and server versions
and the account IDs that support asks for. This answers whether people (and
support) use it to copy those details.

| Event             | When                                                                                    | Properties                                          |
| ----------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `app_info_copied` | A row or Copy All Details copied its value to the clipboard. Once per session per item. | `item: account_id \| purchases_id \| all \| other`. |

Never the copied value.

## Notification settings

Settings → Notifications is the one page for every reminder and alert. Moving them there was meant to help people find them.

| Event                          | When                                               | Properties |
| ------------------------------ | -------------------------------------------------- | ---------- |
| `notification_settings_opened` | The page opens, from any way in. Once per session. | none       |

Each setting keeps its own change event (`week_plan_reminder_changed`, `unlogged_day_reminders_changed`, `month_report_reminder_changed`, `streak_reminders_changed`, `routine_reminder_toggled`, `buddy_join_request_notifications_changed`, `badges_setting_changed`), so compare those rates before and after the move. Never which setting was looked at.

## Announcements

Remote announcements in the notifications tray (the `announcement` flag; see
[`feature-flags.md`](./feature-flags.md#announcements)) answer whether people
read a notice or wave it away. `announcement_dismissed` is sent when the User
dismisses one (including Clear All) and `announcement_link_opened` when they tap
its link, each with `announcement_id`, the payload's `id` that we set. Reach
comes from the flag's `$feature_flag_called`. Never the text or the link.

## Update reveal

Returning installs that update across `UPDATE_REVEAL_VERSION` see the update
reveal once: the splash collapses into the app tile, then an optional tour of the
release. `update_reveal_opened` fires when it appears, with `source` (`launch`,
`tray`, `whats_new`, or `dev`), `entrance` (`intro` picks up from the splash,
`calm` is the same under Reduce Motion, `replay` fades in over the app), and
`reveal_version`. `update_reveal_closed` fires once when it closes, with
`source`, `method` (`later`, `close`, `done` for the last page's Take me home,
or `back` for Android's back button), `stage` (`intro` if it closed before the tour, `tour` otherwise),
`pages_viewed` and `page_count` (pages shown for this platform, role, Buddies
availability, and Apple Watch support, fixed when the tour opens; `watch` and
`siri` show only on an iPhone, `siri` only for roles that log hours),
`last_page` (a bounded page id such as `navigation`, `buddies`, `watch`, or
`more`), and `elapsed_ms` (wall
clock, including time in the share sheet). Compare
`stage: intro` with `method: later` to see who skips the tour, and
`last_page`/`pages_viewed` to see where tours end. A tour closed by quitting the
app sends no close event. Choosing Later leaves an `update_reveal` tray item
that replays it.

## Post-update review prompt

After a returning install finishes a major update announcement — either the
update reveal tour (`source: update_reveal`, skipping when the User tapped Later
on the intro) or a `sheet`-level What's New (`source: whats_new`, skipping when
the User tapped See all) — eligible iOS and Android installs see the review
prompt screen once the 120-day cooldown (`lastTimeRequestedAReview`) is clear.
`review_prompt_shown` fires when the screen opens (`source`: `update_reveal`,
`whats_new`, or `dev`). Tapping Continue fires `review_prompt_rate_tapped`,
starts the cooldown, invokes the native store rating dialog, and flips the
button to Write a review; tapping it again fires
`review_prompt_write_review_tapped` and opens the store review page. Tapping
Not happy? Send feedback opens the PostHog API survey
(`review_prompt_feedback_opened`, `review_prompt_feedback_submitted`, or
`review_prompt_feedback_unavailable` when offline or unready). Closing fires
`review_prompt_dismissed` with `source`, `after_rate` (boolean), and `method`
(`close`, `back`, or `feedback_submitted`). Never records review text or star
ratings.

## Badges

Badges count calendar months, never hours, and are earned on the device (ADR
0019). These events answer whether people grow badges as they use the app,
how much history upgraders bring with them, whether anyone hides or stops
sharing them, and whether buddies encourage each other's badges. Properties are
the fixed catalog's ids, a badge count, and bounded keys: never record counts,
months, dates, buddy ids, or names.

| Product question                                               | Events / properties                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do people grow badges as they use the app, and which ones?     | `badge_earned` (`badge`: a collection or One-time Badge id such as `monthsShared` or `firstBibleStudy`; `level`: 1–4, or 0 for a One-time Badge; `kind`: `collection` \| `one_time`; `after_action`: whether the User's own action just earned it, which offers the full-screen celebration, or it arrived another way and waits on the Home card, ADR 0021). Live unlocks only, from something done this month or last; history never sends it. Once per badge per device: a badge that arrives through iCloud Sync isn't sent again.                                                                                                   |
| Do unlock toasts work better than taking over the screen?      | `unlock_toast_shown` (`kind`: `badge` or `pet_item`), once per toast when it first shows. `unlock_toast_closed` (`kind`; `outcome`: `opened` for tapped open, `swiped`, `timeout`, `background` when the app left while it showed, `expired` when its moment passed behind a takeover, `replaced`, or `dismissed`), once per toast. Only after the User's own action, so a handful at most per session.                                                                                                                                                                                                                                  |
| Do unlocks that wait in the tray still reach people?           | `unlock_opened_from_tray` (`kind`: `badge` or `pet_item`), when View on a tray item opens the full-screen moment. Dismissing the item sends the tray's own events.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| How much history do upgraders and importers bring?             | `badges_history_found` (`count`: badges stored quietly). Once, on a device's first evaluation, when existing history already reaches badges. Later imports and restores add their badges quietly without an event.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Does the one-time welcome lead people to their badges?         | `badges_welcome_closed` (`action`: `look` for Take a look, which opens the profile, or `later` for Later or Android's back). Once per device at most: the "Your badges are here" screen shows only after a device's first evaluation finds history (the same moment as `badges_history_found`), never right after onboarding, on a launch that didn't show the update reveal, and closing it settles it.                                                                                                                                                                                                                                 |
| Do people hide badges, stop sharing them, or turn off alerts?  | `badges_setting_changed` (`setting`: `show` for Show badges in Features → Streaks & Badges, `share` for Badges in Buddies Settings, `alerts` for Badge Alerts; `enabled`; `scope`: `all` or `buddy` for `share` and `alerts`, from Buddies Settings for All Buddies or one buddy). Committed changes only.                                                                                                                                                                                                                                                                                                                               |
| Do people open their collection, and from where?               | `badges_opened` (`source`: `profile_overlay`, `profile_card`, `celebration` for See all badges on a new badge, `welcome` for Take a look when the profile isn't set up yet, `settings`, or `other`; `earned_count`: badges the User has earned, every level counted). Once per session and source. Opening one badge full screen sends nothing.                                                                                                                                                                                                                                                                                          |
| Do people look through a buddy's whole collection?             | `buddy_badges_opened` (no properties). See all on a buddy's page, once per session. Never which buddy or what they hold; opening one of their badges full screen sends nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Do buddies encourage each other's badges, how, and from where? | `badge_reaction_sent` (`emoji`: the reaction's id, `party` \| `confetti` \| `fire` \| `clap` \| `thumbsUp` \| `raisedHands`; `level`: the buddy's badge level, 1–4, or `null` for a One-time Badge; `source`: `bell` for Encourage on the buddy's news in the notification bell, `badge_view` for the full-screen badge). Once each time the User picks a reaction on a buddy's badge, including a change to another one; picking the one already chosen sends nothing. Comparing `source` shows whether one-tap Encourage in the bell brings more encouragement than the badge view. Never which buddy, whose badge, or the collection. |

## Pet companion

The Pet Companion is an opt-in Home section (`docs/pet-companion.md`). These
events answer whether people take the offer, which animals they choose, whether
a pet that fell asleep or died brings them back, whether people decorate its
room, how its room items unlock, whether they share it, and whether anyone finds
the hidden moments. Properties are fixed ids only: never the pet's name, hearts,
days, keepsakes, streak count, or anything about a visiting buddy. Pats, rubs and tricks send
nothing per touch.

| Product question                                                | Events / properties                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --- | --- | --- | --- | --------------------------------------------------------------------------- |
| Do people want a companion when Home offers one?                | `pet_prompt_answered` (`choice`: `choose` for Choose a pet or a tap on one of the animals, which opens the picker, or `not_now`, which hides the offer until Pet is turned on in Settings → Features → Home Screen; `species`: the animal tapped, only for a tap on one). Once per answer.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Which animals and coats do people pick?                         | `pet_adopted` (`species`: `lion` \| `dog` \| `cat` \| `donkey` \| `lamb`; `coat`: the species' coat id, `default` for one-coat species). Once per adoption, from the picker. Comparing it with `pet_prompt_answered` (`choose`) shows how many leave the picker without adopting.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Do people finish the intro after adopting?                      | `pet_intro_closed` (`step`: the furthest of the 3 steps seen, 1–3; `finished`: `true` when Done was pressed, `false` when the sheet was pulled down first). Once per adoption, when the intro closes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Do people find the pet's details by tapping its card?           | `pet_details_opened` (`from`: `header` for the card's name row, `room` for a tap on the room away from the pet, `menu` for Hat & Room… in the long-press menu). Once per opening.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Do people change their pet later, and to what?                  | `pet_appearance_changed` (`species`, `coat` as above). Once per saved Change Pet that changes something.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Do people decorate the room, and with what?                     | `pet_room_changed` (`part`: `hat` \| `windowTime` \| `windowSeason` \| `wallColor` \| `wallPattern` \| `floor` \| `bed` \| `shelf` \| `lamp` \| `sign`, with `option` the picked option id, e.g. `hat` / `cap`, `floor` / `stone`, `sign` / `plan`, `windowTime` / `live`; or `part` `window` with `option` `live` \| `fixed` for the Live window switch; `from`: `room` for a pick in the pet's details, `shop` for an item put on right after buying it in the Shop). Once per session for each `part` and `from`, so the first option picked for a part in a session, not every one tried; picking the option already chosen sends nothing. Which items get picked soon after they're bought or found shows whether they're worth saving for. |
| Do the secret items get found, and how fast?                    | `pet_room_item_unlocked` (`items`: the secret item or hat ids found together, sorted and comma-separated, e.g. `bed:clam,hat:duck`; `count`: how many; `by`: `secret`, the only value since the Shop, ADR 0035). One event each time the device first stores newly found items, however many open at once (until November 2026 it sent one event per item, `item`); each item is reported once, so at most 76 per companion; an item synced from another device isn't sent again, but two devices that find the same item before syncing each send it. Regular items are bought, not unlocked (`pet_item_bought`). The dev harness's opened secrets (`override({ secrets: true })`) send nothing.                                                |
| Does the User open a pet item's reveal into Decorate Room?      | `pet_unlock_reveal_closed` (`action`: `decorate` for Try it on or Decorate Room, `done` for Done, the backdrop or Android's back). Once per reveal, which opens only from an unlock toast or tray item.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Do people visit the Shop, and from where?                       | `pet_shop_opened` (`from`: `room` for the Shop button in the pet's details, `more` for the More in Shop card that ends a part's items there, opening the Shop at the first one still for sale, `menu` for Shop… in the Home card's long-press menu, `price_drop` for Go to Shop on the notification tray item that tells someone the price cut gave them coins back (ADR 0066)). Once per opening of the Shop.                                                                                                                                                                                                                                                                                                                                   |
| What do people buy, and at what price?                          | `pet_item_bought` (`item`: the room item or hat id, e.g. `floor:stone`, `hat:cap`; `part`: as in `pet_room_changed`; `price`: what it cost in coins, a whole number, in the ×10 units since the Spiritual Routine release (ADR 0057), so earlier prices read 10 times smaller, and about a third of before from the November 2026 price cut (ADR 0066)). Once per purchase, so at most one per item for sale per companion. Comparing it with `pet_shop_opened` shows how many browse without buying, and which prices hold people back. Coins are never sold, so no money is involved.                                                                                                                                                          |
| Do people try an item's reactions before buying it?             | `pet_item_preview_played` (`item`: the hat or room item id, e.g. `hat:bowl`, `floor:koi`; `part`: as in `pet_room_changed`; `trigger`: `pat` \| `coins` \| `grow`, where `grow` is Watch it grow under the Little fig tree (`hat:fig`), which plays its growth from sprout to full tree; `from`: `shop` \| `room`). Only when someone presses Pat, New coins or Watch it grow under an item's card, not the pat that plays when an item is picked. It replaced `pet_hat_preview_played` (`hat`) before that one reached a release.                                                                                                                                                                                                               |
| Do people keep the reward animations, or turn them off?         | `reward_animations_changed` (`enabled`). Once per change of the Reward animations switch, in Settings → Rewards or Pet Settings. It's on by default, so the count that turn it off answers whether the stack wears thin.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Which reward sounds do people pick?                             | `reward_sounds_changed` (`sounds`: `signature` \| `classic` \| `click` \| `soft` \| `wood` \| `analog` \| `thock` \| `off`). Once per tap on a sound set in Settings → Rewards or Pet Settings, the current one included (each tap previews it). Turning sounds off here is separate from Settings' audio switch, which this doesn't see.                                                                                                                                                                                                                                                                                                                                                                                                        |
| Is the reward stack too long, and where do people cut it short? | `reward_stack_skipped` (`slot`: `toast` above the bottom toasts, `celebration` inside a streak celebration, `card` over the pet's Home card; `phase`: `play` \| `hold` \| `slam` \| `fly` \| `count`; `lines`: how many lines the run had; `played`: how many had stomped in). Once per tap that ends a run early. A run that plays to its end sends nothing, so compare against saves (`time_entry_created`, `visit_created`). No amounts or labels.                                                                                                                                                                                                                                                                                            |
| Do people share their pet?                                      | `pet_share_opened` (`from`: `menu` for Share… in the card's long-press menu, `details` for Share in its details), once per opening of the share card; then `pet_shared` (`sign`: whether the picture included the wall sign), once per Share on the card, after the share sheet with the picture closes. Comparing the two shows how many open the card without sharing it. The share sheet doesn't say whether the picture was sent, so read it as "the picture was offered"; failures send nothing (a toast says so).                                                                                                                                                                                                                          |
| Do people let buddies see their pet?                            | `pet_sharing_changed` (`enabled`; `scope`: `all` or `buddy`, from Buddies Settings for All Buddies or one buddy). Once per change of the Pet switch in Buddies Settings (shown once a companion exists). Turning it off stops the pet visiting buddies' rooms.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Does a sleeping pet or one that died bring people back?         | `pet_woken` (`from`: `asleep` \| `died`). Once per wake, which can happen at most once a day.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Does anyone find the hidden moments?                            | `pet_secret_found` (`secret`: `trick` \| `twirl` \| `gift` \| `paradise` \| `star` \| `rainbow` \| `visitor` \| `gold`). Once per secret per installation (a flag in the separate `pet-secrets` MMKV store, holding only the ids): the first time a trick or the twirl plays, a gift is kept, the paradise walkers or shooting star show, the rainbow shows, a buddy's pet visits, or the hearts are gold.                                                                                                                                                                                                                                                                                                                                       |
| Do people look at their buddies' pets?                          | `buddy_pet_room_viewed` (no properties). A buddy's page showed their pet's room (they share a pet and the User's pet section is on Home). Once per session; never which buddy, pet, or room.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Do people use a visiting buddy pet to get to their day?         | `pet_visitor_action` (`action`: `activity` for View Plan or View Follow-up, `buddy` for View <buddy>, `hide` for Hide <buddy>'s Pet; `activity`: `plan` \| `followUp` \| `followUpInvitation`, what the visit came from; `from`: `home` for a visiting pet's long-press menu on the card, `details` for the Visiting Today list opened from the pet's details). Once per menu choice or row tap; nothing about the buddy. Turning visits off in Pet Settings sends `buddies_sharing_changed` (`setting: pet_visits`).                                                                                                                                                                                                                            |
|                                                                 |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |     |     |     |     | parent of f52c712a9 (chore: trim analytics volume and error tracking noise) |
| Product question                                                | Events / properties                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------                                                                                                      |
| Do people want a companion when Home offers one?                | `pet_prompt_answered` (`choice`: `choose` for Choose a pet or a tap on one of the animals, which opens the picker, or `not_now`, which hides the offer until Pet is turned on in Settings → Features → Home Screen; `species`: the animal tapped, only for a tap on one). Once per answer.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Which animals and coats do people pick?                         | `pet_adopted` (`species`: `lion` \| `dog` \| `cat` \| `donkey` \| `lamb`; `coat`: the species' coat id, `default` for one-coat species). Once per adoption, from the picker. Comparing it with `pet_prompt_answered` (`choose`) shows how many leave the picker without adopting.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Do people finish the intro after adopting?                      | `pet_intro_closed` (`step`: the furthest of the 3 steps seen, 1–3; `finished`: `true` when Done was pressed, `false` when the sheet was pulled down first). Once per adoption, when the intro closes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Do people find the pet's details by tapping its card?           | `pet_details_opened` (`from`: `header` for the card's name row, `room` for a tap on the room away from the pet, `menu` for Hat & Room… in the long-press menu). Once per opening.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Do people change their pet later, and to what?                  | `pet_appearance_changed` (`species`, `coat` as above). Once per saved Change Pet that changes something.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Do people decorate the room, and with what?                     | `pet_room_changed` (`part`: `hat` \| `windowTime` \| `windowSeason` \| `wallColor` \| `wallPattern` \| `floor` \| `bed` \| `shelf` \| `lamp` \| `sign`, with `option` the picked option id, e.g. `hat` / `cap`, `floor` / `stone`, `sign` / `plan`, `windowTime` / `live`; or `part` `window` with `option` `live` \| `fixed` for the Live window switch; `from`: `room` for a pick in the pet's details, `shop` for an item put on right after buying it in the Shop). Once per session for each `part` and `from`, so the first option picked for a part in a session, not every one tried; picking the option already chosen sends nothing. Which items get picked soon after they're bought or found shows whether they're worth saving for. |
| Do the secret items get found, and how fast?                    | `pet_room_item_unlocked` (`items`: the secret item or hat ids found together, sorted and comma-separated, e.g. `bed:clam,hat:duck`; `count`: how many; `by`: `secret`, the only value since the Shop, ADR 0035). One event each time the device first stores newly found items, however many open at once (until November 2026 it sent one event per item, `item`); each item is reported once, so at most 76 per companion; an item synced from another device isn't sent again, but two devices that find the same item before syncing each send it. Regular items are bought, not unlocked (`pet_item_bought`). The dev harness's opened secrets (`override({ secrets: true })`) send nothing.                                                |
| Does the User open a pet item's reveal into Decorate Room?      | `pet_unlock_reveal_closed` (`action`: `decorate` for Try it on or Decorate Room, `done` for Done, the backdrop or Android's back). Once per reveal, which opens only from an unlock toast or tray item.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Do people visit the Shop, and from where?                       | `pet_shop_opened` (`from`: `room` for the Shop button in the pet's details, `more` for the More in Shop card that ends a part's items there, opening the Shop at the first one still for sale, `menu` for Shop… in the Home card's long-press menu, `price_drop` for Go to Shop on the notification tray item that tells someone the price cut gave them coins back (ADR 0066)). Once per opening of the Shop.                                                                                                                                                                                                                                                                                                                                   |
| What do people buy, and at what price?                          | `pet_item_bought` (`item`: the room item or hat id, e.g. `floor:stone`, `hat:cap`; `part`: as in `pet_room_changed`; `price`: what it cost in coins, a whole number, in the ×10 units since the Spiritual Routine release (ADR 0057), so earlier prices read 10 times smaller, and about a third of before from the November 2026 price cut (ADR 0066)). Once per purchase, so at most one per item for sale per companion. Comparing it with `pet_shop_opened` shows how many browse without buying, and which prices hold people back. Coins are never sold, so no money is involved.                                                                                                                                                          |
| Do people try a hat's reactions before buying it?               | `pet_hat_preview_played` (`hat`: the hat id, e.g. `bowl`; `trigger`: `pat` \| `coins`; `from`: `shop` \| `room`). Only when someone presses Pat or New coins, not the pat that plays when a hat is picked.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Do people keep the reward animations, or turn them off?         | `reward_animations_changed` (`enabled`). Once per change of the Reward animations switch, in Settings → Rewards or Pet Settings. It's on by default, so the count that turn it off answers whether the stack wears thin.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Which reward sounds do people pick?                             | `reward_sounds_changed` (`sounds`: `signature` \| `classic` \| `click` \| `soft` \| `wood` \| `analog` \| `thock` \| `off`). Once per tap on a sound set in Settings → Rewards or Pet Settings, the current one included (each tap previews it). Turning sounds off here is separate from Settings' audio switch, which this doesn't see.                                                                                                                                                                                                                                                                                                                                                                                                        |
| Is the reward stack too long, and where do people cut it short? | `reward_stack_skipped` (`slot`: `toast` above the bottom toasts, `celebration` inside a streak celebration, `card` over the pet's Home card; `phase`: `play` \| `hold` \| `slam` \| `fly` \| `count`; `lines`: how many lines the run had; `played`: how many had stomped in). Once per tap that ends a run early. A run that plays to its end sends nothing, so compare against saves (`time_entry_created`, `visit_created`). No amounts or labels.                                                                                                                                                                                                                                                                                            |
| Do people share their pet?                                      | `pet_share_opened` (`from`: `menu` for Share… in the card's long-press menu, `details` for Share in its details), once per opening of the share card; then `pet_shared` (`sign`: whether the picture included the wall sign), once per Share on the card, after the share sheet with the picture closes. Comparing the two shows how many open the card without sharing it. The share sheet doesn't say whether the picture was sent, so read it as "the picture was offered"; failures send nothing (a toast says so).                                                                                                                                                                                                                          |
| Do people let buddies see their pet?                            | `pet_sharing_changed` (`enabled`; `scope`: `all` or `buddy`, from Buddies Settings for All Buddies or one buddy). Once per change of the Pet switch in Buddies Settings (shown once a companion exists). Turning it off stops the pet visiting buddies' rooms.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Does a sleeping pet or one that died bring people back?         | `pet_woken` (`from`: `asleep` \| `died`). Once per wake, which can happen at most once a day.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Does anyone find the hidden moments?                            | `pet_secret_found` (`secret`: `trick` \| `twirl` \| `gift` \| `paradise` \| `star` \| `rainbow` \| `visitor` \| `gold`). Once per secret per installation (a flag in the separate `pet-secrets` MMKV store, holding only the ids): the first time a trick or the twirl plays, a gift is kept, the paradise walkers or shooting star show, the rainbow shows, a buddy's pet visits, or the hearts are gold.                                                                                                                                                                                                                                                                                                                                       |
| Do people use a visiting buddy pet to get to their day?         | `pet_visitor_action` (`action`: `activity` for View Plan or View Follow-up, `buddy` for View <buddy>, `hide` for Hide <buddy>'s Pet; `activity`: `plan` \| `followUp` \| `followUpInvitation`, what the visit came from; `from`: `home` for a visiting pet's long-press menu on the card, `details` for the Visiting Today list opened from the pet's details). Once per menu choice or row tap; nothing about the buddy. Turning visits off in Pet Settings sends `buddies_sharing_changed` (`setting: pet_visits`).                                                                                                                                                                                                                            |

## Spiritual Routine

Spiritual Routine is an opt-in Home section for daily Bible reading, personal
study, meeting prep and family worship (ADR 0057). These events answer whether
people take the invite, which habits they keep, whether reminders help, whether
reading plans get started and finished, and how much gets logged. Properties
are fixed ids, booleans and small counts only: never a portion, book, chapter,
the worship label, or a day.

Checking a habit sends nothing per tap. Instead, `routine_day_logged` is a
daily rollup: once a day, for the most recent previous day with any check that
hasn't been reported yet on this device (a flag in local storage, not synced).

| Product question                                          | Events / properties                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do people take the invite, and which habits do they keep? | `routine_enabled` (`habits`: the ids turned on, from `bibleReading` \| `personalStudy` \| `midweekPrep` \| `weekendPrep` \| `worship`; `from`: `invite` for setup from the Home invite, `settings` for turning it on in Settings; `midweek_prep_days_before` and `weekend_prep_days_before`: 0–6, each meeting's Prep starts choice, only from the invite and only when that prep habit is on). Once per setup saved. `routine_prompt_dismissed`, once per Not now on the Home invite. `routine_disabled`, once per turning the whole feature off.                                                                                                                                                                |
| Which habits do people turn on or off later?              | `routine_habit_toggled` (`habit`: as above; `on`). Once per change on the Spiritual Routine settings page.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Do people open a habit's details, and from where?         | `routine_habit_opened` (`habit`: as above; `from`: `home` for a row on the Home card, `routine` for a row on the Spiritual Routine screen). Once per open of a habit's own screen. Checking a portion there, read ahead or not, still sends nothing per tap.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| When do people want meeting prep to start?                | `routine_prep_start_changed` (`meeting`: `midweek` \| `weekend`; `days_before`: 0–6, where 0 is the meeting day only; the default is 2). Once per change of either meeting's Prep starts on the Spiritual Routine settings page.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Do people want a daily reminder?                          | `routine_reminder_toggled` (`on`). Once per change of the reminder switch; it's off by default.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Do people start reading plans, and which?                 | `routine_plan_started` (`kind`: `canonical` \| `chronological` \| `custom`; `chapters_per_day`: 1–10, only for a plan read in whole chapters at a chosen amount (absent for the one-year pace of `canonical` and `chronological`); `verses_per_day`: 2–20, only for a plan read in verses; `books`: how many books a `custom` plan covers, 1–66; `resumed`: `true` when switching back to a plan run already started). Once per start or switch. Going back to Daily sends nothing. `routine_plan_changed` (the same properties, without `resumed`), once per change to the books or the amount of the plan in use before anything in it is read. Settings apply each change at once, so one plan can send a few. |
| Do people give a plan a finish date?                      | `routine_plan_finish_date_set` (`kind` as above; `on`: `true` when Set a finish date is switched on, `false` when it's switched off; `days_left`: whole days from today to the date first offered, only when `on`). Once per change of the switch in Plan dates; moving either date sends nothing.                                                                                                                                                                                                                                                                                                                                                                                                                |
| Do people finish them, and how long does it take?         | `routine_plan_finished` (`kind` as above; `days_taken`: whole days from the run's start to its finish). Once per finished run, on the device that read its last portion.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Do people read the day's portion in JW Library?           | `routine_reading_opened` (`from`: `home` for the open button on the Home card's Bible reading row, `plan` for Read in JW Library on the Bible reading screen; `unit`: `chapters` \| `verses`). Once per tap; the link names no passage.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| How much of the routine gets logged, and late?            | `routine_day_logged` (`habits`: the ids checked that day; `count`: how many; `backfilled`: `true` when any check was made on a later day than the one it's for). At most once a day, for a previous day (see above).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

## Sharing the app

`app_share_tapped` records a tap on Share Link, with `source` (`settings` for
Settings → Share WitnessWork; `update_reveal` came from the update reveal tour's
last page in 1.44.0 and 1.44.1 before their OTA update replaced it with Take me
home).
`app_share_completed` follows with the same `source` and `outcome`: `dismissed`
when iOS reports the share sheet was closed without sharing, otherwise
`shared`. Android's share sheet doesn't report a choice, so every Android
completion reads `shared`; treat it as "the sheet opened". `app_share_failed`
carries only `source`. The message holds the two store links and nothing about
the user. QR code scans happen on the friend's phone and can't be measured;
screen tracking (`ShareApp`) shows how often the code is opened from Settings.

## Navigation preferences

Users can reorder the Home, Contacts, Progress, Schedule, and Territories tabs
in Preferences → Tab Order; Home remains the launch tab. `tab_order_changed` measures adoption
of this preference with `order` (comma-separated bounded route names, including
Progress and Territories even when hidden) and `source` (`drag` on iOS, `buttons` on Android and the web). Generic menu and
navigation interactions remain removed.

## App icons

Supporters pick a Home Screen icon in Preferences → App Icon (iOS only).
`app_icon_changed` answers which icons and groups people choose, so new icons
follow what's popular. It is sent once per successful change, which is rare.

| Event              | When                                    | Properties                                                                                                                            |
| ------------------ | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `app_icon_changed` | The Home Screen icon changed to a pick. | `icon`: the chosen icon (`Default`, `Seasonal`, or an icon name); `group: classic \| colors \| pets \| scenes \| seasons \| playful`. |

## Progress cards

Progress → Month shows the month's report, then cards the User picks: Daily
Pace, Studies, Days Out, Visits, Credit, Weeks, Projected Month, Days, Service
Year, Year Pace, Streak, Lifetime, and Mileage. They're edited in place, like
Home Screen widgets (Edit Cards, or holding a card, which lifts it): remove,
resize by the corner handle, drag to move, Add Cards, Reset Cards. Edits save as they're made. The product questions are
which cards people want and whether they find the editor; one event per
editing session answers both:

| Event                       | When / properties                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `progress_cards_customized` | Editing a Progress tab's cards finished (Done, leaving the screen or the tab, or Android's Back) with a different layout than it started with. `tab`: whose cards, `month`, `year`, or `all_time`. `source`: how editing started, `footer` (Edit Cards after the cards), `card` (holding a card, which lifts it), or `add` (Add Cards with no cards left). `header` (Edit Cards in the header) stopped once that button left the header (ADR 0036). `cards`: the layout afterwards as comma-separated `card:size` pairs. `card_count`, `added`, `removed`, `resized` (counts), `moved` (two cards changed order), `reset` (the layout ended at the defaults, by Reset Cards or by hand). |

Opening the editor without changing anything sends nothing. No hours, goals,
names, or dates are sent; card ids and sizes are a fixed list.

On the Year tab, Milestones (`milestones`) and the list of months (`months`) are
cards too, so the same event answers whether people rearrange Progress Year and
whether they choose the long months form: `tab = year` with `moved`, and
`months:full` (every month) against `months:compact` (the default short list
that scrolls) in `cards`. A removed one is missing from `cards` and counted in
`removed`. No separate event.

## Home sections

Home's sections (Approaching Conversations, Service Report, Quick Actions,
Mileage, This Week, Timer, Did You Know, and Service Year Summary on iPad) are rearranged in place
the same way: Edit Home Screen in a section's long-press menu, or holding empty
space, starts editing; sections jiggle, drag to move, the minus hides one (with
Undo), and Add Sections shows hidden ones again. Features → Home Screen still
does the same with switches and arrows. Whether people find and use the in-place
editor is the question; one event per editing session answers it:

| Event                    | When / properties                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `home_screen_customized` | Editing finished (Done, tapping empty space, leaving Home, or Android's Back) with a different layout than it started with. `source`: `menu` (a section's Edit Home Screen), `footer` (the Edit Home Screen button after the sections), or `background` (holding empty space). `sections`: the shown sections afterwards, comma-separated, in order. `hidden`, `shown` (counts hidden and shown again), `moved` (two sections changed order). |

Opening the editor without changing anything sends nothing. Section keys are a
fixed list; nothing in the sections is sent.

## Plan details

Tapping a Plan opens Plan Details: the Plan read-only, with Edit and a More menu
in the header and its buddies below. Screen tracking (`Plan Details`,
`previous_screen`) shows its reach and where people come from. Edit,
Duplicate, and Log as Time are taps, so they send nothing here; what they lead
to is already counted (`plan_created`, `time_entry_created`). One event counts
the outcomes nothing else does:

| Event                 | When / properties                                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `plan_details_action` | `action`: `delete` (a delete was confirmed) or `invite_buddy` (Invite Buddies added a buddy in place). `plan_kind`: `day` or `recurring`. `linked`: the Plan follows a buddy's invitation. |

Invite for a buddy who asked to join sends `buddy_join_request_answered`
(`invited`), as it does from the bell. Answering a buddy's invitation here sends
`buddy_invitation_answered` with `source: plan_details`. Plan titles, dates,
times, places, notes, ids, and buddy names are never sent.

## Visit details

Tapping a Visit (a timeline card, Contact Details' Last conversation line, Home's
Follow-up card, a Follow-up reminder, a buddy's reply, or an outgoing Follow-up
on a buddy's page) opens Visit Details in a sheet: the Visit read-only, with
Edit and a More menu in the header, its Follow-up, and the buddies invited
along. Screen tracking (`Visit Details`, `previous_screen`) shows its reach and
where people come from. Edit, Log Visit, Reschedule, and Dismiss are already
counted downstream (`visit_created`, `follow_up_rescheduled`,
`follow_up_dismissed`). One event counts the outcomes nothing else does:

| Event                  | When / properties                                                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `visit_details_action` | `action`: `delete` (a delete was confirmed) or `invite_buddy` (Invite Buddies added a buddy to the Follow-up in place). `not_at_home`: the Visit was a Not at Home. `has_follow_up`. |

Contact names, notes, topics, dates, ids, and buddy names are never sent.

## Schedule calendar

The Schedule tab has a Month view (continuous weeks with this and next month's
goals above them) and a Year view (the Service Year's twelve months), switched
in the header, by pinching, or by tapping a Service Year divider. The product
question is whether people zoom out to plan across months and the Service
Year, and which way in they find.

| Event                       | When / properties                                                                                                                                          |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schedule_year_view_opened` | The Year view opened. `source`: `toggle` (header switch), `pinch`, or `divider` (a Service Year divider in the weeks). Capped once per session and source. |

Zooming back into a month, scrolling between months, and jumping to today send
nothing. No dates, goals, or hours are sent.

## Route planning

Plan Today's Route is a Supporter feature on iOS and Android. Anyone can open
it: non-Supporters see their own stops, with a Supporter card in place of Find
Shortest Route. That card is the `today_route` gate placement (see Supporter
feature conversions); its button opens the paywall directly, so this placement
has no `supporter_gate_viewed`/`supporter_gate_clicked` sheet stage. An entry
event answers which placements people find, and three outcome events answer
whether Supporters use it, whether a planned route turns into a drive, and why
planning fails:

| Event                           | When / properties                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `route_plan_entry_opened`       | An entry point opened the route screen. `surface`: `home_follow_ups` (Plan Route on Home's conversations card), `home_day` (Home's day sheet), `schedule_day` (Schedule's day sheet), `schedule_inspector` (iPad), `plan_menu` (Plan Route in a Plan's menu, which ties the route to that Plan), `day_menu` (touching and holding a day), or `contacts_map` (the Today's Route chip on the Contacts map); `supporter` (boolean); `future_day` (boolean: a day after today, planned ahead). |
| `route_plan_created`            | Shortest Order put the stops in order. `stop_count` (stops in the route, a chosen start included), `removed_count` (stops the user took out), `start` (`current_location`, `stop` for the first stop, or `place` for a chosen place or Plan), `optimized` (always `true` from the route builder).                                                                                                                                                                                          |
| `route_plan_failed`             | Planning stopped with `error_code`: `location` (no fix), `location_denied`, `offline`, `timeout`, `no_route`, `daily_limit`, `rate_limited`, `supporter_required`, `supporter_check_failed`, `suspended` (account suspended), `device_unverified` (this device can never open an account session), `verify_later` (verifying this device has to wait), `unavailable`, or `failed`. `supporter_required` on a device that shows Supporter status points at entitlement drift.               |
| `route_plan_navigation_started` | The first navigation-app hand-off for a planned route: `app` (`apple`, `google`, `waze`), `handoff` (`route` for one multi-stop link, `stopByStop` for one stop at a time), `stop_count`. Later stops and repeat taps aren't captured. Opening the app is not proof the drive happened.                                                                                                                                                                                                    |
| `route_stops_reordered`         | The first time in a visit that the user moved a stop (drag or Move Up/Down). `stop_count`. Later moves in the same visit aren't captured.                                                                                                                                                                                                                                                                                                                                                  |
| `route_stop_added`              | A stop the day didn't already have was added: `source` (`place` from search, `contact`, `coordinates` pasted into search, `map` from the Add Stop sheet's map, `map_pin` from touching and holding the route map, `home`, `kingdom_hall`, or `contacts_map` for Contacts picked on the Contacts map with Plan Route). `count` (Contacts added at once) comes only with `contacts_map`; it counts those not already on the route that fit.                                                  |
| `route_plan_linked`             | The route was tied to one of the day's Plans. `starts_at_plan` (boolean: the Plan has a place, so the route now starts there); `source`: `menu` (picked in Details), `plan` (opened from the Plan's menu), or `new_plan` (a Plan made from the route to invite buddies).                                                                                                                                                                                                                   |
| `route_finish_set`              | Where the day finishes was changed. `finish`: `last_stop`, `start` (back to the start), `home`, `kingdom_hall`, or `place` (any other place).                                                                                                                                                                                                                                                                                                                                              |
| `route_saved_place_set`         | Home or the Kingdom Hall was saved for one-tap use. `place`: `home` or `kingdom_hall`. Never the address.                                                                                                                                                                                                                                                                                                                                                                                  |
| `route_buddy_invited`           | A buddy chip in the route builder's Invite Buddies row invited a buddy to the route's Plan. Taking one off isn't captured. No properties.                                                                                                                                                                                                                                                                                                                                                  |

Opening the screen is covered by screen tracking (`TodayRoute`), so
`$screen` → `route_plan_created` → `route_plan_navigation_started` is the
adoption funnel. Stop names, addresses, coordinates, times, and record ids are
never sent; only counts and the bounded keys above.

## Apple Watch and Wear OS

Neither watch app has an analytics client. The phone captures watch events
(the iPhone for an Apple Watch, the Android phone for a Wear OS watch) when its
JavaScript next runs, which can be well after the action on the watch. The
phone's platform (`app_platform`) tells the two watches apart. Events never carry entry
ids, dates, durations, Type names or timer values.

| Event                          | When / properties                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `time_entry_created`           | An entry made on the watch is saved on the phone. `source: watch`, `watch_origin` (`app`, `shortcut` for Siri/Shortcuts, `timer` for a saved timer; on Wear OS `ongoing_activity` for Stop Timer on the running timer's notification), `entry_mode` (`hours`, or `checkbox` for the shared-in-ministry marker), `has_category`, `has_note: false`. A repeated delivery of the same entry is not counted again.                                                                                                                                                                                                                                                                                  |
| `mileage_trip_added`           | A trip logged with Siri on the Apple Watch is saved on the iPhone. `source: watch`, `entry_mode: distance`, `round_trip`, `has_note: false`, `logged_again: false`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `watch_timer_action_completed` | The watch started or paused the phone's timer. `action` (`started`, `paused`), `origin` (`app`, `shortcut`, `up_next` for Start Timer on an Up Next Plan; on Wear OS `tile` for the tile's button and `ongoing_activity` for Pause Timer on the running timer's notification). Watch requests the phone never received aren't recorded.                                                                                                                                                                                                                                                                                                                                                         |
| `watch_entry_skipped`          | A watch or Siri entry wasn't saved. `reason` (`deleted` when it was deleted on a device before it arrived, `invalid`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `watch_entry_adjusted`         | A watch or Siri entry was saved as Standard because its Type was deleted first. `reason: category_removed`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `watch_app_status`             | At most once a week per phone while the watch app is installed: the adoption baseline for both watches. `complication_enabled` (a WitnessWork complication is on a watch face); `progress_complication` and `up_next_complication` (that complication is on a face or in the Smart Stack); `progress_complication_styles` (the Monthly Progress styles in use, comma-separated: `default` for the ring and the other families, `range` for the gauge from zero to the goal, `symbol` for the gauge with a clock; omitted when none is), all omitted until the watch app has reported its complications. On Wear OS also `tile` (the Monthly Progress tile is added); never sent from an iPhone. |

## Siri and Shortcuts

Answers which Siri actions people use, on which device, and what stops them.
Siri on the iPhone and iPad runs in an App Intents extension that can't reach
analytics, so it leaves events for the app to capture when its JavaScript next
runs. The watch's actions are recorded by the iPhone when it receives them;
failures on the watch aren't recorded. Events never carry ids, dates,
durations, distances, Type or car names.

| Event                   | When / properties                                                                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `siri_action_completed` | A Siri or Shortcuts action finished. `action` (`add_time`, `start_timer`, `pause_timer`, `stop_timer`, `log_trip`), `device` (`iphone`, `ipad`, `watch`). On the watch, timer actions also send `watch_timer_action_completed` with `origin: shortcut`. |
| `siri_action_failed`    | An action on the iPhone or iPad couldn't finish. `action`, `device`, `reason` (`not_set_up`, `hours_logging_off`, `invalid_duration`, `timer_empty`, `timer_too_long`, `mileage_off`, `no_car`, `invalid_distance`, `failed`).                          |
| `time_entry_created`    | An entry made with Siri on the iPhone or iPad is saved. `source: siri`, `entry_mode: hours`, `has_category`, `has_note: false`. Watch entries use `source: watch` (above).                                                                              |
| `mileage_trip_added`    | A trip logged with Siri on the iPhone or iPad is saved. `source: siri`, `entry_mode: distance`, `round_trip`, `has_note: false`, `logged_again: false`.                                                                                                 |

## Development logging and validation

The shared logger controls SDK debug output. Development logs are on by default;
production logs require Developer Tools. `EXPO_PUBLIC_SILENT=true` or `1` silences
logs without changing analytics consent. Capture logs indicate queued events,
not proof of ingestion. Do not copy secret configuration or diagnostic payloads
into public reports.

Run `pnpm run typecheck`, `pnpm run lint`, and the Vitest suite. Tests against the
pinned SDK cover iOS/Android capture, production filtering, unknown events, daily
and session limits, consent hydration/withdrawal/retries, legacy identity/queue
migration, URL removal, and survey history. Hook tests cover flag exposure versus
fetching, multivariate values, and opt-in behavior. Native menu tests preserve
selection and accessibility actions on both platforms after generic telemetry
removal.

This change requires an app/OTA release to reduce deployed traffic. Existing
clients continue sending their old events. No hosted dashboards, billing limits,
or campaigns are mutated by the code change. Use
[`posthog-audit-events-report.md`](../posthog-audit-events-report.md) for the
pre-change event volumes and dashboard dependencies. Review dashboard denominators
at rollout and compare production event counts by app/build/update version.

## Surveys

The app's `SurveyProvider` uses PostHog's built-in `PostHogSurveyProvider` to
automatically fetch and render eligible **Popover** surveys after onboarding.
Create and launch future popover campaigns in PostHog without adding IDs to the
app or shipping another release. Questions, appearance, audience, and recurrence
follow the installed React Native SDK's capabilities and cache/refresh behavior.
New app-specific events/properties or unsupported SDK features still need an app
change. Disable partial-response collection for these campaigns so dismissal
does not submit unfinished answers. Popover translations use SDK language detection.
The provider reuses the existing client and does not enable touch/screen
autocapture or session replay.

### Supporter invitations

The feedback invitation in the notifications tray uses the same PostHog client
and anonymous device identity as ordinary analytics. Survey responses are an
explicit exception to the structural-event contract: text deliberately submitted
in the SDK survey is sent as `survey sent` with PostHog's question IDs and response
properties. Do not attach Contacts, Notes, ministry records, or other app text.
Dismissing the tray item (or clearing the tray) or the modal sends `survey
dismissed` without partial response text. No session replay or touch capture is
enabled by this integration.

PostHog manages the two API campaigns, their questions, translations, availability,
and targeting. RevenueCat-based local eligibility distinguishes current paid
access from a recent confirmed lapse. See [ADR 0013](adr/0013-supporter-feedback-surveys.md)
for campaign links, default recurrence/dismissal behavior, and rollout steps.

Manage Subscription's One last thing step also offers the lapse campaign as an
optional "Tell us why you're cancelling" row while the subscription still
renews or is paused. Its `survey shown`, `survey sent` and `survey dismissed`
events carry the session property `survey_source: manage_cancel`, so those
answers can be told apart from the lapse invitation's. Answering or dismissing
it there marks the campaign seen, so the lapse invitation doesn't ask again.

### Buddy detail

A buddy's detail screen answers whether people plan together from it and make
it their own. All properties are bounded enums; no names, nicknames, relay ids,
or dates are sent.

| Event                             | When                                                                                                                                                | Properties                                                                                                                |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `buddy_plan_invite_opened`        | Invite to a Plan opened the Plan form with the buddy preselected.                                                                                   | `source: buddy_detail \| buddy_detail_day`. Saving still sends `plan_created` (`invited_buddies`).                        |
| `buddy_plan_same_time_opened`     | Plan the Same Time opened a prefilled Plan form.                                                                                                    | `source: buddy_detail \| buddy_plans_for_day`, `has_start_time`.                                                          |
| `buddy_invitation_answered`       | The User answered or changed their answer to a buddy's Plan or Follow-up invitation.                                                                | `source: notifications \| buddy_detail \| plan_details \| follow_up_details \| home`, `type: plan \| followUp`, `answer`. |
| `buddy_invitation_answer_retried` | Try Again on an answer that reads Not sent yet, once the send settles. Shows how often answers fail to send and whether retrying gets them through. | `sent` (whether the answer reached the relay).                                                                            |
| `buddy_customized`                | A nickname was saved or a color was chosen (Supporter-only).                                                                                        | `setting: nickname \| color`.                                                                                             |

### Plans from a buddy's invitation

A Plan the User joined by answering Going follows its organizer, and the User
keeps their own hours, reminder, and Type. These answer whether people make
those Plans their own, and whether seeing who's going leads people who meet on
a Plan to pair. Never names, relay ids, Plan details, or how many are going.

| Event                     | When                                                                                                                                                          | Properties                                                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `buddy_linked_plan_saved` | Save on the Edit form of a Plan that follows a buddy's invitation (hours, reminder, or Type).                                                                 | `own_hours`: the User's hours differ from the organizer's after saving.                                                                                              |
| `buddy_guest_tapped`      | Someone on Who's Going who isn't the User's buddy was tapped (`opened`: the note on how to become buddies showed), or its Show My Buddies Code (`show_code`). | `action: opened \| show_code`. Pairings that follow show as `buddy_paired`; the Buddy Code screen's view has `previous_screen`. Tapping a buddy there sends nothing. |

### Buddies sharing

`buddies_sharing_changed` answers what people withhold from buddies, and from
whom, so the defaults can follow what they actually choose: whether they turn
off their photo, pioneer status, streak, or Plans, hide Plan start times, hide
buddies from the calendar, or pause sharing, and for how long. `scope` says
whether the change was for All Buddies or for one buddy over them, which shows
whether per-buddy settings get used. Committed changes only. Badges keep
`badges_setting_changed` (`setting: share`, now with `scope`), and alerts keep
`buddy_join_request_notifications_changed` and `badges_setting_changed`
(`setting: alerts`), each with `scope`.

`buddies_setting_reset` and `buddies_settings_undone` answer whether the way
back is found: a buddy's setting sent back to All Buddies, and Undo in Buddies
Settings' header.

| Event                     | When                                                                                                                   | Properties                                                                                                                                                                                                                                                                                                               |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `buddies_sharing_changed` | A setting changed in Buddies Settings (All Buddies or a buddy's), the Buddies intro, or Resume on the Buddies screen.  | `setting: photo \| tenure \| streak \| plans \| plan_times \| calendar \| pet_visits \| pause`; `scope: all \| buddy`. Switches send `enabled`; `plan_times` sends `value: exact \| timeOfDay \| daysOnly`; `pause` (All Buddies only) sends `value: off \| week \| month \| indefinite`. No names, relay ids, or dates. |
| `buddies_setting_reset`   | The undo arrow beside one of a buddy's settings, or the one at the top that has them follow All Buddies in everything. | `setting`: one of the above, `join_alerts`, `badge_alerts`, `badges`, `pet`, or `all` for the one at the top; `scope: buddy`. Never which buddy.                                                                                                                                                                         |
| `buddies_settings_undone` | Undo in Buddies Settings' header took back a change made there.                                                        | `scope: all \| buddy`: where the change was made.                                                                                                                                                                                                                                                                        |

### Buddies pairing

`buddies_opened` (`source: schedule_row | home_together | profile | sidebar |
plan_form | route_builder`, `has_requests`) counts the ways into Buddies.
`schedule_row` is the Buddies row under Schedule's title (before 1.46.0,
`schedule_header` was its header button), `home_together` is the Together
section Users can add to Home, `profile` is the Buddies row on the Profile, and
`sidebar` is the iPad sidebar's Buddies tab. `plan_form` is Invite Buddies on a
one-time Plan's form before any buddy is confirmed, and `route_builder` is
Invite Buddies in the route builder's Details before then, so they show whether
wanting to invite someone brings people to set Buddies up. ADR 0036 makes
Buddies a tab once the Buddies screen reaches 20% of weekly active Users;
compare the sources to see which entry point brings them.

`buddy_paired` answers which platform pairings complete: iPhone with iPhone,
iPhone with Android, Android with Android. Each side records it once, when the
pairing completes: the inviter after confirming a request (`role: inviter`),
the invitee when that confirmation arrives (`role: invitee`). Count
`role: inviter` for pairings; compare both roles to see confirmations that
never reached the other side. The User's own platform is the event's `app_platform`.

| Event          | When                         | Properties                                                                                                                                                                                                                                                                                    |
| -------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `buddy_paired` | A Buddies pairing completed. | `role: inviter \| invitee`, `buddy_platform: ios \| android \| web \| unknown` (`unknown` when the buddy's build predates the field), `reconnect` (a former buddy came back after an account key change; leave these out when counting new pairings). No names, relay ids, or invite details. |

The buddy's platform travels inside the end-to-end encrypted invite card, claim,
and `pair.confirmed` (see `docs/buddies-protocol.md`); the relay never sees it,
and the app never shows it.

### Buddies after an account key change

When the User changes their account key, Buddies moves to a new inbox and
invites each buddy back ([Reconnect invites](./buddies-protocol.md#reconnect-invites)).
These events answer how many buddies come back: compare `buddy_reconnect_claimed`
with `buddy_reconnect_sent`. `buddy_reconnect_skipped` counts changes that
could send no invites at all, and `buddy_reconnect_not_sent` buddies who got
none. Buddies on a version from before reconnect
invites never send `buddy_reconnect_claimed`; they see the User leave. Each
event fires at most once per buddy per key change, so volume stays tiny.

| Event                      | When                                                                                                                                                               | Properties                                                                                                                                                                                                        |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `buddy_reconnect_sent`     | On the device that changed the key: one buddy's reconnect invite reached the relay.                                                                                | None.                                                                                                                                                                                                             |
| `buddy_reconnect_claimed`  | On a buddy's device: they tapped Reconnect and this device's claim landed on the new inbox. Not sent when another of their devices claimed it first.               | None.                                                                                                                                                                                                             |
| `buddy_reconnect_skipped`  | On the device that changed the key: the old inbox couldn't name the new one as its successor, so no buddy was invited and every pairing was left. Once per change. | `reason`, as the relay answered: `forbidden` (the old inbox isn't this account's), `conflict` (refused the new inbox twice), `suspended` (for 7 days), or `noSuccessor` (gone without one).                       |
| `buddy_reconnect_not_sent` | On the device that changed the key: one buddy got no reconnect invite, and their old slot was sealed and left without one.                                         | `reason`: `sealed` (the slot was already sealed, by someone else who holds the old key), `failed` (the relay refused the invite 3 times), or `noRoom` (the new inbox had no room for it, which shouldn't happen). |

No names, relay ids, keys, or invite details.

### Buddies on another device

`buddies_device_joined` answers whether Buddies follows people to their other
devices: how many Users with iCloud Sync get Buddies started on a second device
without setting it up, and whether it arrives with their buddies. It's sent
once per device, when Buddies starts there from the key the User already has,
or from the key a handoff or a passkey sign-in just brought (`via: handoff`,
`via: passkey`).
`buddies_device_join_failed` answers how often that start fails, and why, so a
slow or failed start after a reinstall shows up instead of only in device logs.
`buddies_restoring_shown` counts how often someone opens Buddies while it's
still bringing their buddies back, the gap where the screen would otherwise
look empty.

| Event                        | When                                                                                                                                                           | Properties                                                                                                                                                                |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `buddies_device_joined`      | Buddies started by itself on a device with iCloud Sync (or Drive) on, or right after Set Up Another Device or Sign In with a Passkey brought the account here. | `buddies`: how many buddies it restored (0–5); `via: sync \| handoff \| passkey`. No names, relay ids, or dates.                                                          |
| `buddies_device_join_failed` | That start failed before this device read its buddies. At most once per reason per session.                                                                    | `via` as above; `reason`: the sync failure (`offline`, `rate_limited`, …); `registered`: whether this device had already registered, so the next sync finishes the start. |
| `buddies_restoring_shown`    | Buddies opened while this device was still bringing back the User's buddies, so it showed "Bringing back your buddies" instead of the intro. Once per session. | None.                                                                                                                                                                     |

### Invitations not sent

`buddies_share_not_sent` answers how often a Plan, Follow-up, or Shared Car
invitation never reaches a buddy, and why: refused while the User's account is
suspended (it isn't held for later), or the pairing had ended before it went
(found by a send or a sync, or the buddy's inbox was gone). Sent once per reason
for a burst of them (half a second), from the device that tried; the User sees
an alert, and a Plan also shows a "Not sent" row. A Shared Car invitation that
didn't go stays open on the car until it lapses.

| Event                    | When                                                            | Properties                                                                                         |
| ------------------------ | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `buddies_share_not_sent` | Invitations were found that can't be sent and won't be retried. | `reason: suspended \| gone`, `buddies` (how many, 1–5). No names, relay ids, Plan dates, or times. |

### Buddies alerts

`buddies_alerts_shown` answers whether named Buddies alerts work in the field,
and why they fall back to the generic template when they don't (for example, a
Keychain access group missing from a production build would show up as
`noContext`). Alerts are counted on the device: by the iOS Notification Service
Extension in the App Group, and by the Android push task. The app sends the
counts once when it next comes to the foreground with Buddies running, then
clears them. The User's platform is the event's `app_platform`.

| Event                  | When                                                       | Properties                                                                                                                                                                                                                                                                                                                                                |
| ---------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `buddies_alerts_shown` | Buddies alerts arrived since the last report (foreground). | `named`, `fallback`, `quiet` (counts; `quiet` is a push muted on this device), `fallback_reasons` (comma-separated, sorted: `noContext`, `noEvent`, `unknownSender`, `unreadable`, `unknownKind`, `fetch`, `keyChanged` (the relay refused the inbox's owner key after an account key change), `timeout`, `error`). No kinds, names, relay ids, or dates. |

### Buddies Alpha feedback

The Buddies screen's Alpha badge, its More menu, and Buddies Settings open the
Buddies Feedback screen, which explains Alpha and then opens the API survey
[WitnessWork Buddies feedback (Alpha)](https://us.posthog.com/project/492895/surveys/01a0f037-23cd-0000-e818-63a4821064d8)
(`schedule: always`, so testers can send feedback repeatedly). Its ID lives in
`src/features/buddies/lib/feedback.ts`; edit questions in PostHog.

Usage events retain `buddies_feedback_submitted` (`diagnostics` boolean),
`buddies_feedback_unavailable` (survey not loaded, for example offline), and
`buddies_feedback_attachment_failed`, all with bounded `source`. Badge taps,
feedback screen views, survey starts, abandonment, and successful attachment
bookkeeping are no longer separate usage events. Explicit responses and
attachments still use the survey contract below.

**Opt-in diagnostics.** Off by default; only when the user turns on Include
Diagnostics _and_ submits the survey, the app sends one `survey attachment`
event (a `survey ` event, so it passes with usage analytics off, like the
response itself). It shares a random `feedback_id` with the `survey sent`
response, which gets it as a session-only property, and has `kind:
diagnostics`: platform, OS, device model, app version/build, locale, time zone,
and Buddies _counts_. It never sends buddies' names, cards, shares, relay ids,
or keys, because that data is other people's and end-to-end encrypted. It never carries the
User's own records: no backup, Contacts, Notes or ministry records. Earlier
versions also attached a full backup as `kind: backup` events.

### Shared Cars

Shared Cars (ADR 0056, behind the `shared-cars` flag) answers whether people
share a car's mileage with others, whether the people they invite join, and how
shared cars end. `shared_car_shared` is sent once a car's whole history has
reached the server and the car has moved out of the User's own store; `resumed`
says the share stopped part-way (the app closed or went offline) and finished
later, which shows whether seeding a large history is reliable.
`shared_car_joined` is sent when an invitation's join works, with how many
people are on the car then. `shared_car_ended` is sent by each device the car
ends on, except a device following another of the User's devices that left it
(`left_elsewhere`), which already counted. Invitations go to buddies through
Buddies: `shared_car_invite_sent` counts each one, `shared_car_invite_answered`
how the buddy answered it (with `shared_car_invite_sent` it gives the share of
invitations that are answered, and how; a Join doesn't count when the User was
on the car already, since another of their devices joined it and counted it),
and `shared_car_invite_canceled` the ones the inviter took back or that closed
because the buddy stopped being one. An invitation a rekey sends again counts
once. Rekeys, syncs and live signals send nothing, except
`shared_car_sync_failed`: a car's sync (or a share's resumption) that failed,
by reason, once a day per reason, which shows whether syncing works for people
and why not. Being offline, a timeout, and a cancel
send nothing. The key check reasons say how often a car waits for its key on a
device, and how often something offered a key nobody vouches for (ADR 0056). `shared_car_share_started` and `shared_car_share_failed`, with
`shared_car_shared`, show how often sharing a car finishes and why it doesn't
(a share that failed part-way may still finish on a later sync, which then
sends `shared_car_shared` with `resumed`). `shared_car_member_removed` counts
the owner removing someone; leaving and Stop Sharing are `shared_car_ended`.
`mileage_person_filter_used` answers whether people on Shared Cars look at one
person's trips; it's sent once a session at most. Joining a car turns Mileage
Tracking on when it was off: `mileage_tracking_changed` with `source:
shared_car_joined`.

| Event                        | When                                                                                                                                                               | Properties                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shared_car_shared`          | One of the User's own cars became a Shared Car.                                                                                                                    | `resumed` (boolean).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `shared_car_joined`          | The User joined a Shared Car from an invitation.                                                                                                                   | `people` (2–10): how many are on the car with them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `shared_car_ended`           | A Shared Car ended for the User, who kept its copy.                                                                                                                | `reason: left \| stopped \| last_member \| gone`: they left, they stopped sharing it, everyone else had left (the owner's car became their own again), or the server said the car is gone (they were removed, or its owner stopped sharing).                                                                                                                                                                                                                                                                                                                                        |
| `shared_car_invite_sent`     | The User invited a buddy to a Shared Car.                                                                                                                          | None.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `shared_car_invite_answered` | The User answered a buddy's invitation to their Shared Car, on the device they answered on.                                                                        | `answer: joined \| declined`. A join also sends `shared_car_joined`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `shared_car_invite_canceled` | An invitation the User sent closed before it was answered.                                                                                                         | `reason: user \| buddy_gone`: they canceled it, or the buddy was removed or left Buddies (counted by each of the User's devices that learns it).                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `shared_car_share_started`   | The User tapped Share Car… on one of their own cars (they have a buddy to invite).                                                                                 | None.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `shared_car_share_failed`    | Sharing a car stopped with an error the User saw, or a share that stopped part-way gave up for good in the background (the User is told; the car stays their own). | `reason`: the failure's code, such as `network`, `suspended`, `disabled`, `limit`, `too_large`, `bad_request`, `no_account_key` or `not_found`.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `shared_car_sync_failed`     | A car's sync, or a share's resumption, failed. Once per UTC day per reason; offline, timed out and cancelled syncs send nothing.                                   | `reason`: the failure's code, such as `forbidden`, `rate_limited`, `disabled`, `suspended`, `upgrade_required`, `bad_request`, `not_ready`, `no_account_key` or `unknown`. Also the key checks: `key_unverified` (nothing vouches for the car's current key on this device yet, so the car waits), `key_mismatch` (a wrap or the key chain offered another key for an epoch this device already trusts; it kept its own), and `member_unverified` (the owner's device didn't rekey because someone on the car has no member record it can vouch for). Never ids, names, or amounts. |
| `shared_car_member_removed`  | The owner removed someone from a Shared Car.                                                                                                                       | None.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `mileage_person_filter_used` | The Mileage screen showed one person's trips (Me, or someone on a Shared Car). Once per session.                                                                   | `filter: me \| person`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

None carries names, space or member ids, car names, trips, distances, or
invitation details.

### Shared Territories

Shared Territories (ADR 0047) answers whether
people share territories, how (the whole territory or some streets, with buddies
or with a guest link), whether the buddies they invite join, and whether
hand-offs get used. `territory_shared` is sent each time the User shares with
buddies, with `scope` (`whole` or `streets`) and `people` (how many buddies were
picked). `territory_invite_answered` is sent on the device that answered a
buddy's invitation, with `answer` (`joined` or `declined`) and `handoff`
(whether the invitation handed them a street); a Join doesn't count when the
User was on the territory already. `territory_link_created` counts guest links,
with `streets` (how many streets it covers), and `territory_link_ended` counts
links the User ended early (links that expire or end with a return send
nothing). `territory_handoff` counts hand-offs, with `action`: `handed`,
`taken_back` (the owner took it back), `given_back` (the holder gave it
back), or `kept` (the owner ended the territory, and the holder's streets
became a territory of their own). `territory_sync_failed` is a shared territory's sync that failed, by
`reason`, once per UTC day per reason; offline, timeouts and cancels send
nothing. `territory_streets_suggested` is sent once each time the owner leaves
Find Streets in the Outline after it checked at least one point, whether or not
they added any, with `points` (how many outline points the geocoder answered),
`found` (distinct street names found), `added` (streets added) and `stopped`
(whether the search ended early, from a geocoder error or because they left).

| Event                               | When                                                                                                        | Properties                                                                                                                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `territory_created`                 | The User saved a new territory from Add Territory.                                                          | `location: none \| link \| manual`, `outline`, `link`, `photo`, `name`, `return_by` (booleans: which optional fields were filled).                                          |
| `territory_door_recorded`           | The User recorded a door on a street. Once per UTC day.                                                     | `access: owner \| member \| assigned` (of the first door that day).                                                                                                         |
| `territory_shared`                  | The User shared a territory with buddies.                                                                   | `scope: whole \| streets`, `people` (count).                                                                                                                                |
| `territory_invite_answered`         | The User answered a buddy's invitation to a territory.                                                      | `answer: joined \| declined`, `handoff` (boolean).                                                                                                                          |
| `territory_link_created`            | The User made a guest link.                                                                                 | `streets` (count), `days` (how long the link lasts).                                                                                                                        |
| `territory_link_lifetime_changed`   | The User changed how long a live guest link lasts.                                                          | `days` (the new length, from now).                                                                                                                                          |
| `territory_link_ended`              | The User ended a guest link early.                                                                          | None.                                                                                                                                                                       |
| `territory_handoff`                 | A street was handed off, taken back, or given back by the User, or kept when the owner ended the territory. | `action: handed \| taken_back \| given_back \| kept`.                                                                                                                       |
| `territory_sync_failed`             | A shared territory's sync failed. Once per UTC day per reason.                                              | `reason` (a Shared Spaces error code).                                                                                                                                      |
| `territory_streets_suggested`       | The User left Find Streets in the Outline after it checked at least one point.                              | `points`, `found`, `added` (counts), `stopped` (boolean).                                                                                                                   |
| `territory_notes_scanned`           | Scan Notes on Add Results From Notes finished.                                                              | `outcome: scanned \| empty \| cancelled \| denied \| failed`, `pages` (count).                                                                                              |
| `territory_notes_read`              | Read Notes finished on Add Results From Notes.                                                              | `reader: scribe \| device`, `reason` (device only: `notOffered`, `scribeOff`, `limited`, `offline`, `unavailable`, `failed`, `tooLong`), `entries`, `problems` (counts).    |
| `territory_notes_added`             | Entries from notes were added after review.                                                                 | `reader`, `reason` (as above), `entries`, `do_not_calls` (counts).                                                                                                          |
| `territory_menu_action`             | The User chose an action from a territory's or a street's long-press menu.                                  | `surface: territory \| street`, `action` (the item's name, such as `map`, `return`, `markWorked` or `delete`).                                                              |
| `territories_view_changed`          | The User changed the sort or a filter on the Territories list.                                              | `sort: recent \| returnBy \| number \| progress`, `direction: asc \| desc`, `filters` (the filters on, comma-joined: `overdue`, `notHome`, `streetsLeft`; empty when none). |
| `territory_insights_ready`          | Enough doors were counted for Territory Insights, once per device.                                          | `visits` (count), `territories` (count with visits).                                                                                                                        |
| `territory_insights_opened`         | The User opened Territory Insights.                                                                         | `source: card \| tray \| territory \| list` (`territory`: a territory's own card; `list`: By Territory on Insights).                                                        |
| `territory_insights_loading_hidden` | The User hid the Insights card until there are enough doors (✕ or the long-press menu).                     | `source: card \| territory`, `visits` (count recorded so far).                                                                                                              |
| `territory_insights_chart_explored` | The User first picked a value on an insights chart, once per chart per visit.                               | `chart: hour \| day \| dayAndHour`, `scope: all \| territory`.                                                                                                              |

`territories_view_changed` answers whether people sort or filter the Territories
list, and by what. It's sent once per change, from the filter chips or the Sort & Filter sheet,
with the sort, direction and filters now in effect. The choice stays on the device.

`territory_created` and `territory_door_recorded` answer how many people adopt
Territories: how many create one, which of the form's optional fields they fill
in (`location` says whether the map pin came from a pasted link or was placed by
hand), and how many people record doors on a given day. Doors recorded by a
guest are counted by `territory_guest_first_record`, and doors added from paper
notes by `territory_notes_added`.

Territory Insights events answer how many people record enough doors to see
insights, whether the tray notification or the card on the Territories tab
brings them in, and which charts they read. None of them carry a day, an hour,
an answer rate or anything about a house.

`territory_menu_action` answers whether the long-press menus on the
Territories list and the Streets card get used, and for which actions, so the
menus can keep only what people reach for. It is sent once per chosen action,
never on opening a menu.

Add Results From Notes events answer whether people scan paper notes, how
often Scribe AI reads them versus the on-device reader (and why it fell back),
and how much of what is read ends up added. Scribe AI's server side counts the
same reads as `api_scribe_territory_notes` (counts and usage only).

None carries names, space, member or link ids, territory numbers or names,
streets, addresses, door records, or the notes' text.

## Account and recovery key

These answer whether people save their recovery key (ADR 0026), whether
recovery keys bring accounts to new phones, and how often using one costs
someone their Buddies data. They're rare by nature: once a session at most for
viewing, and once per action otherwise.

| Event                   | When                                                                                                      | Properties                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `recovery_key_viewed`   | Settings → Account → Security showed the recovery key. Once per session.                                  | `auth: device \| step_up \| session \| none` (the device's own authentication ran, the web's passkey step-up passed, the web was still inside the server's window after signing in or a recent step-up, or no screen lock is set), `created` (viewing it created the account key).                                                                                                                                                  |
| `recovery_key_exported` | The User copied the key, the share sheet reported it shared, or (web sign-up) downloaded or printed it.   | `method: copy \| share \| download \| print` (`print`: the print dialog opened).                                                                                                                                                                                                                                                                                                                                                    |
| `recovery_key_used`     | Use a Recovery Key finished, or showed that this device can't be verified.                                | `outcome: replaced \| unchanged \| declined \| failed \| unverified \| retired \| key_change_unfinished` (`unchanged`: the key was already this device's; `declined`: the User cancelled the warning; `unverified`: this device can never attest, so the form didn't show; `retired`: a key change replaced the key, so it was refused; `key_change_unfinished`: a key change on this device must be continued or discarded first). |
| `account_key_replaced`  | This device's account key was replaced, from a recovery key, a handoff, a passkey, or (dev builds) Tools. | `source: recovery_key \| handoff \| passkey \| tools`, `buddies_removed` (count), `had_inbox`, `buddies_kept_elsewhere` (the old account's other devices keep its buddies, so only this device signed out of Buddies), `registered` (the new account's session opened right away), `same_account` (the key is the account this device was last on, after its key changed: nothing was left or released).                            |

Never the key, the recovery key, `accountPub`, the account id, or inbox ids.
Mistyped keys send nothing: the form refuses them before they can be used.

### Changing the account key

These answer whether people who start Change Account Key finish it, and where
it stops when it doesn't (ADR 0039; docs/account-key-change.md). A change is
rare: one of each per change at most; `opened` and `discarded` show how many
who open it leave before the key changes. A change stopped at a step retries on
every launch and foreground, so its `resumed` and `failed` events are sent at
most once a day per stage.

| Event                          | When                                                                                                      | Properties                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------ | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `account_key_change_started`   | The checks passed and the new key was made (step 1), before its recovery key shows.                       | `platform: ios \| android \| web`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `account_key_change_completed` | Every step finished and the old key was deleted.                                                          | `platform`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `account_key_change_resumed`   | A launch found a change the server committed and carried it on (after a crash or a lost answer).          | `platform`, `stage: committed \| stored \| resealed \| buddies-reset` (where it picked up).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `account_key_change_failed`    | The change stopped: another device changed the key first, storing the key failed, or a later step failed. | `platform`, `stage` (the last stage recorded; absent for a browser's refusal before step 1), `reason: conflict \| key_retired \| store \| step \| session_too_new \| no_passkey \| unsupported \| step_up` (`conflict` and `key_retired`: another device changed the key first, and this device's new key was discarded; `store`: the platform store refused the key; `step`: re-sealing or the Buddies reset stopped, to be retried; the web's: `session_too_new`, the browser signed in less than a day ago, `no_passkey`, the account has no passkey for this site to confirm with, and `unsupported`, the browser has no Web Locks, all before any new key, and `step_up`, the passkey check (the step-up sheet, also recorded as `web_step_up` with `action: change_account_key`) was cancelled, refused or failed in the browser, or the server asked for it again, at step 3 with the change kept). |
| `account_key_change_opened`    | Change Account Key opened.                                                                                | `entry: settings \| device_signed_out \| resume` (Settings → Account → Security, the offer after signing out a device, or Continue on an unfinished change).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `account_key_change_discarded` | The User left a change before it went through, and its new key was deleted.                               | `stage: pending \| confirmed` (leaving the new recovery key, or Discard New Key on an unfinished change).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

Never a key, the recovery key, `accountPub`, the account id, slot or photo
ids, or a device name.

### Account sessions

These answer whether devices can open an attested account session (ADR 0027)
and why they can't. A device opens one when its account first connects, after
90 days, and after a session ends; refreshing the access token sends nothing.

| Event                    | When                                                                                                                          | Properties                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `account_session_opened` | A session opened.                                                                                                             | `reason: new \| expired \| ended \| unsaved \| handoff \| renewed` (`expired`: the last one reached 90 days; `ended`: the server ended it, so refreshing it failed; `unsaved`: the keystore couldn't save a refreshed token, so the stored one was stale; `handoff`: the new phone in Set Up Another Device; `renewed`: it replaced this device's live session in its last 30 days).                                                                                                                                                                                                    |
| `account_session_failed` | Opening one failed. Once per UTC day per reason. Cancelled attempts, and offline attempts that didn't time out, send nothing. | `reason: timeout \| attestation_device \| attestation_temporary \| attestation_failed \| unavailable \| upgrade \| rateLimited \| server` (`timeout`: a request while opening it, App Attest registration included, ran out of time; `attestation_device`: this device or app can't be verified; `attestation_temporary`: Apple, Google, or the server couldn't check it just then), `server_reason`: ww-api's stable reason, such as `device_integrity_failed`, when it gave one; `source: renewal` when renewing a live session failed (the device keeps that session until it ends). |

Never the account id, `accountPub`, session ids, tokens, the device label, or
the attestation itself.

### One RevenueCat customer per account

This answers whether a device joins the account's RevenueCat customer through
the sync data, which ADR 0040 §7 adds, or still only through the account file,
and how often a device without RevenueCat does so ahead of it. Adoptions are
rare: one when a device joins, and one when a purchase elsewhere moves the
account to another id.

| Event                | When                                                                                                               | Properties                                                                                                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `account_id_adopted` | This device adopted another device's RevenueCat id ([sync](./icloud-sync.md#one-revenuecat-customer-per-account)). | `source: account_file \| sync` (where the winning claim was seen), `revenuecat`: whether RevenueCat is set up on this device (false: Android without an SDK key; the id waits for it). |

Never the RevenueCat id, the account id, or the claim's time.

### Account devices and activity

These answer whether people look at their signed-in devices and account
history (ADR 0028), whether a reused sign-in is ever in front of them, and
whether signing a device out works.

| Event                       | When                                                      | Properties                                                                                               |
| --------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `account_devices_viewed`    | Devices listed the account's devices. Once per session.   | `devices` (count).                                                                                       |
| `account_activity_viewed`   | Account Activity showed its first page. Once per session. | `entries` (count on the first page, at most 50), `suspicious` (the page has a `session.refresh_reused`). |
| `account_device_signed_out` | The User confirmed Sign Out on another device.            | `outcome: ok \| failed`, `platform: ios \| android \| web \| dev \| unknown` (the signed-out device's).  |

Never session ids, device names or labels, entry contents, or the account id.

#### Photo storage

These answer whether people open Photo Storage (Settings → Sync → Manage
Storage), how full their Cloud Sync photo storage is when they do, and which
clean-up actions they use.

| Event                   | When                                                            | Properties                                                                                                                  |
| ----------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `photo_storage_viewed`  | Photo Storage showed the account's breakdown. Once per session. | `percent_used` (rounded to the nearest 10), `has_unused` and `has_recently_deleted` (whether those clean-ups were offered). |
| `photo_storage_cleaned` | The User confirmed a clean-up action and it finished or failed. | `action: unused \| recentlyDeleted \| all`, `outcome: done \| failed`.                                                      |

Never file names, photo counts, sizes, or which records held a photo.

#### Sign-in notices

These answer whether people see the tray's notices for new sign-ins on their
other devices (ADR 0038 §9), and whether they follow them to Devices
or Passkeys or dismiss them. `account_device_signed_out` and `passkey_removed`
show what they did there.

| Event                      | When                                                                                                                           | Properties                                                                                                                                                                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sign_in_notice_shown`     | The open tray showed a sign-in notice. Once per row; a later sign-in that joins the row makes it a new row and sends it again. | `kind: session \| approval \| passkey \| overflow` (a new sign-in, a browser approved from another phone, a passkey added, or a read that stopped at 250 entries and opens Account Activity), `count: 1 \| 2_4 \| 5_plus` (how many entries the row stands for; a burst is one row). |
| `sign_in_notice_tapped`    | The User tapped the row, opening Devices (Passkeys for `passkey`, Account Activity for `overflow`).                            | `kind`, `count` as above.                                                                                                                                                                                                                                                            |
| `sign_in_notice_dismissed` | The row's X or Clear All.                                                                                                      | `kind`, `count` as above.                                                                                                                                                                                                                                                            |

Never session ids, entry ids, device names or labels, sign-in methods, or the
account id.

### Passkeys

These answer whether people add passkeys on their phones (ADR 0038 §9), how
often a new passkey can unlock the account or only sign in (and why), where
adding one fails or is abandoned, and whether Let It Unlock and removing work.
They're rare: one per action the User starts in Settings → Account → Security → Passkeys, in
onboarding's Save a Passkey step, or in the tray's gentle prompt.

| Event                      | When                                                                                                                                                                                                                                                                                                                                                               | Properties                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `passkey_add_started`      | The User chose Add a Passkey, or Let It Unlock on a Sign-in-only passkey.                                                                                                                                                                                                                                                                                          | `kind: add \| upgrade` (`upgrade`: Let It Unlock), `source: settings \| onboarding \| prompt \| approved_by \| key_change` (where; `approved_by`: the web's "Approved by" screen; `key_change`: the web's Change Account Key, done; Let It Unlock is always `settings`; the same `source` is on `passkey_added` and `passkey_add_failed`).                                                                                                                                                                                                               |
| `passkey_added`            | A passkey was added, or Let It Unlock saved its wrap.                                                                                                                                                                                                                                                                                                              | `kind: add \| upgrade`, `can_unlock` (a wrap at the account's key epoch was saved), `sign_in_only: no_prf \| cancelled \| key_changed \| not_saved` when it can't unlock (`no_prf`: the password manager gave no PRF output; `cancelled`: the User cancelled the confirming sign-in; `key_changed`: the account key changed meanwhile; `not_saved`: the wrap didn't get through).                                                                                                                                                                        |
| `passkey_add_failed`       | Adding or Let It Unlock ended without a passkey that can do more than before.                                                                                                                                                                                                                                                                                      | `kind: add \| upgrade`, `step: owner \| options \| create \| save \| get`, `reason`: `cancelled` (at that step), a `sign_in_only` reason for Let It Unlock, or `owner_failed`, `not_supported`, `domain_not_associated`, `already_registered`, `no_credentials`, `limit`, `offline`, `timeout`, `update_required`, `unverified`, `unavailable`, `rate_limited`, `conflict`, `failed`; in a browser also `step_up_expired`, and `not_created` (the passkey prompt closed, or the browser never showed one; a browser's create never reports `cancelled`). |
| `passkey_removed`          | The User confirmed Remove and the server removed it.                                                                                                                                                                                                                                                                                                               | `can_unlock` (the removed passkey could), `last_unlocking` (it was the account's only passkey that could unlock).                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `passkey_renamed`          | The User saved a new name for a passkey, or cleared it.                                                                                                                                                                                                                                                                                                            | `cleared` (the name was left blank, so the passkey shows the account name again).                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `passkey_onboarding_shown` | Onboarding offered its Save a Passkey step. Once per onboarding, when the flow reaches the step's place; a relaunch or going back to the step doesn't send it again. It's offered only to an account that exists and has no passkey. Adding sends `passkey_added` with `source: onboarding`, and Not Now sends `onboarding_step_skipped` with `step_id: passkeys`. | None.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `passkey_prompt_shown`     | The notifications tray listed the gentle prompt (ADR 0038 §9). Once for each time something earned it, never per render.                                                                                                                                                                                                                                           | `reason: cloud_sync \| backup \| device \| onboarding` (what the User did: turned on Cloud Sync or backup, set up another device, or went through onboarding's steps to the end, on a new install or after Restart Onboarding).                                                                                                                                                                                                                                                                                                                          |
| `passkey_prompt_tapped`    | The User tapped Add a Passkey on the prompt. Each tap; a failed or cancelled try leaves the prompt up. `passkey_added` or `passkey_add_failed` with `source: prompt` follows.                                                                                                                                                                                      | `reason` as above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `passkey_prompt_dismissed` | Not Now, dismissing the row, or Clear All. It backs off for 30 days.                                                                                                                                                                                                                                                                                               | `reason` as above, `answer: not_now \| dismissed` (`dismissed`: the row's X or Clear All, which doesn't count toward stopping), `stopped` (this Not Now reached the phone's limit of 2, which carries across accounts: it never returns).                                                                                                                                                                                                                                                                                                                |

Never credential ids, the user handle or tag, AAGUIDs or provider names, device
labels, PRF output, wraps, or the account id.

Signing in with a passkey on a new phone (ADR 0038 §6) has its own events, so
it's clear how often a phone's passkey unlocks on its own, how often it only
signs in and the other phone or the recovery key finishes, whether finishing
lets it unlock next time, and why sign-ins fail. The web's are
`web_sign_in_*` (below). Each carries `platform: ios | android` and
`entry: onboarding | settings` (onboarding's Welcome back or
Settings → Import Data, or Settings → Account). One per sign-in the User starts.

| Event                          | When                                                                                                                                                                                                         | Properties                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `passkey_sign_in_started`      | The User chose Sign In with a Passkey (the screen opens the sheet at once), or tried again.                                                                                                                  | `platform`, `entry`.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `passkey_sign_in_succeeded`    | The passkey signed in: its key is now this phone's (`unlocked: true`), or it signed in but can't unlock (`unlocked: false`).                                                                                 | `platform`, `entry`, `unlocked`; when not unlocked, `cant_unlock: noWraps \| noPrf \| noneOpened \| wrongKey` and `prf` (it gave PRF output, so finishing saves a wrap).                                                                                                                                                                                                                                                 |
| `passkey_sign_in_failed`       | A sign-in ended without the account here.                                                                                                                                                                    | `platform`, `entry`, `reason: cancelled \| declined` (the replace-key warning) `\| not_supported \| domain_not_associated \| no_credentials \| unknown_passkey \| passkey_failed \| credential \| timeout \| offline \| rate_limited \| update_required \| unavailable \| unverified \| verify_later \| mismatch \| replace_failed \| failed`; `server_reason` (`passkey_failed`'s reason from ww-api) when it gave one. |
| `passkey_sign_in_wrap`         | After a passkey that couldn't unlock, the other phone's QR code or the recovery key brought the key.                                                                                                         | `platform`, `entry`, `outcome: saved` (it unlocks next time) `\| not_saved \| key_changed \| other_account` (the key was another account's) `\| no_prf`.                                                                                                                                                                                                                                                                 |
| `passkey_sign_in_already_here` | The passkey was for the account this phone already has (often picked from Settings → Account, meaning to add one). Nothing is adopted; the phone saves the passkey's wrap from its own key when it had none. | `platform`, `entry`, `unlocks` (the passkey unlocks the account now), `prf`.                                                                                                                                                                                                                                                                                                                                             |

### Update Required

These answer how many people an app version floor or a 426 from ww-api blocks,
and whether they go update.

| Event                          | When                                                                                    | Properties                                                                                                                                         |
| ------------------------------ | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `update_required_shown`        | Update Required covered the app. Once per session and source.                           | `source: config \| server` (`config`: below `minAppVersion` from `GET /app/v1/config`; `server`: ww-api answered 426), `min_version` (when known). |
| `update_required_store_opened` | The User tapped Update WitnessWork (Reload WitnessWork on the web, which has no store). | `source`.                                                                                                                                          |

### Session replay on the web

ADR 0043. The web records 10% of sessions as masked replays, to see where the
new app confuses people. Phones record nothing. Replay runs through the bundled
`posthog-js` (`src/lib/sessionReplay/`), beside the app's own
`posthog-react-native` client. The replay client sends only a recording's
`$snapshot` events (its `before_send` drops everything else), so no event is
counted twice. The app's client still sends every event, flag, survey and crash
report, and each event still carries `app_platform: 'web'`. The two clients keep
separate anonymous ids, so a recording isn't joined to a session's events.

**Who is recorded.** A session is recorded only when every one of these holds,
and each is checked again on every send, so a change stops the recording
immediately:

- It drew into the sample: one draw per browser tab session, kept in
  `sessionStorage`, under 10%. A reload doesn't re-roll it.
- Usage analytics are on (`analyticsEnabled`, hydrated, unlocked).
- It's a production build, as for usage events.
- Data Protection Mode is off.
- The visitor is outside the EU, the UK and Switzerland (the list Data
  Protection Mode defaults on in, `DATA_PROTECTION_REGIONS`), or has turned on
  Share Masked Screen Recordings (`sessionReplayOptIn`, per device, default off).
  Their country comes from Cloudflare (`readVisitorCountry`). An unknown country,
  or one not read yet, asks for the opt-in. The control is in Settings →
  Features → Privacy, shown only to those visitors, and only while analytics
  are on and Data Protection Mode is off.

The recorder loads only for a session that passes all of this, as its own
chunk from the app's origin. Nothing loads from PostHog (`disable_external_dependency_loading`),
and the CSP allows only the profile's ingestion host to connect.

**What's masked, before it leaves the browser.**

- Text: all of it, except an exact match for an interface string in the active
  language only. A string missing from it shows in English and is masked. Names, addresses, notes and any
  sentence built from them never match, so they stay masked. A string with no
  letter in it (a number), a placeholder, a sample name from a preview and a color
  name is never kept. A householder named
  exactly like an interface string (such as "Home") would show.
- Inputs: every value, always. So is text in the note editor, which reads as text
  to the recorder but is typed by the User.
- Attributes: only those a page can't be drawn without are kept (`class`,
  `style` with image addresses removed, `dir`, `role`, `type`, `lang`, and SVG
  shape attributes). `aria-label`, `title`, `alt`, `placeholder`, `href`, `src`,
  `value`, `id` and every `data-*` are blank.
- Blocked: images (including any element whose inline style holds a `url(…)`),
  video, canvases, the map's frame and any other frame. A recording holds an empty box of the same
  size.
- Addresses: the page's address loses its query, hash, and any path segment that
  holds a digit, hyphen, underscore or `%`, or is long.
- Masked text keeps its length and layout, so a three-word name is still three
  words of stars, and a field is uploaded as it's typed, in stars.
- Never recorded: canvas drawing, network requests, headers, bodies, timing, and
  console output. `$posthog_config` carries no secret.
- The recorder draws deep pages only to a depth of 50 elements; anything deeper
  isn't in the recording.

**Events.**

| Event                           | When                                                                                                     | Properties                                                                            |
| ------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `session_replay_opt_in_changed` | A visitor in the EU, the UK, Switzerland, or of unknown country switches Share Masked Screen Recordings. | `enabled`. Never the country. Answers how many of those visitors agree to recordings. |

**Retention and project settings.** PostHog US Cloud keeps recordings 30 days. That's
a setting of the PostHog project (Replay → Data retention), not of the app. Recording
also needs the project's Session replay switched on, with no linked feature flag (this
client evaluates none), and no minimum duration, URL or event trigger the 10% doesn't
expect; the proxy must forward `/array/*` to PostHog's assets host. The
project's own replay settings can't loosen the app's masking: the app's local
values win, field by field.

### Web local data

These answer how often a browser can't save WitnessWork's data (ADR 0037 §6),
and how often people open it in more than one tab. Saves that work send nothing.

| Event                | When                                                                                                                          | Properties                                                                                                                                                             |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `web_storage_failed` | The browser couldn't save, and the User was told. Once per UTC day and reason.                                                | `reason: unavailable \| quotaExceeded \| writeFailed` (`unavailable`: IndexedDB couldn't be opened, so the tab runs from memory), `persisted` (storage is persistent). |
| `web_tab_taken_over` | The User chose Use Here in a tab while WitnessWork was open in another one; sent by the tab that took over, after it reloads. | None.                                                                                                                                                                  |

### Web links

This answers how many people use "Continue on the web" on a contact or Buddies
link page, and how many of them first had to sign in, or come from another
tab, before the link opened (docs/app-links.md "Without the app").

| Event             | When                                                                                                                                                                                       | Properties                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `web_link_opened` | A contact share or Buddies invite link in the web app's address reached the app, past the sign-in screen and App Lock, which opens Import Contact or the pre-accept screen. Once per link. | `kind: contact \| buddyInvite`, `kept` (it waited across a reload first: signing in, Use Here, or a reload on the sign-in screen). Never the link. |

### Territory guest links

These answer whether people who get a territory guest link (ADR 0047) can open
it, and whether they go on to record anything: how many links open to a working
page against how many arrive ended, expired, broken or paused, and how many
guests give a name and then record. The guest page runs before the app's storage
and sign-in, so it has no Settings: it sends under the web's default (usage
analytics on), and like every event only from the production variant. The URL
fragment is cleared before anything loads, and no event carries the link, its
ids, a name, a street or an address.

| Event                          | When                                                                                                        | Properties                                                                                                                                                              |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `territory_guest_page_opened`  | The guest page reached its first answer from the server (or its saved copy). Once per page load.            | `state: ready \| ended \| expired \| invalid \| paused` (`invalid`: the server doesn't know the link, or the page has no link; `paused`: guest links are switched off). |
| `territory_guest_named`        | The guest gave a name for the first time on this link. Renaming sends nothing.                              | None.                                                                                                                                                                   |
| `territory_guest_first_record` | The guest's first door, worked street or do-not-call on this link. Once per guest and link in this browser. | None.                                                                                                                                                                   |
| `territory_guest_link_shared`  | A guest shared the link from the page's Share sheet.                                                        | `method: share \| copy`.                                                                                                                                                |

### Web updates and install

These answer whether people take a new version when WitnessWork offers it, how
often a tab left open falls behind, and whether the Install App banner gets
Android visitors to install (ADR 0037 §6, §7; [`web-offline.md`](web-offline.md)).
None carries a property.

| Event                          | When                                                                                                  |
| ------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `web_update_prompted`          | The update prompt showed for a new version waiting. Once per session.                                 |
| `web_update_accepted`          | The User chose Reload on the update prompt.                                                           |
| `web_stale_chunk_reload`       | A tab open across a deploy asked for a file the new version no longer has, and reloaded itself, once. |
| `web_install_banner_shown`     | The Install App banner showed on an Android browser that can install the web app. Once per session.   |
| `web_install_accepted`         | The User chose Install and accepted the browser's own prompt. A prompt they closed sends nothing.     |
| `web_install_banner_dismissed` | The User closed the banner with its X, and it stays closed.                                           |

### Web sessions

This answers how often the server ends a browser's account session, and why
(ADR 0038 §8): mostly whether the cap of 3 web sessions per account
(`replaced`) or 180 days without use (`expired`) signs people out. Opening and
refreshing a web session send nothing here.

| Event               | When                                                                                 | Properties                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `web_session_ended` | A refresh was refused, or the session reached its expiry, in the tab that found out. | `reason: revoked \| replaced \| expired \| reused \| key_changed \| unknown` (`expired` also covers a `reused` answer for a token this browser had sent before and never stored the answer to), `outcome: wiped \| signIn \| keyChanged` (`wiped`: `revoked` or `reused` (or `key_changed` when the browser couldn't note it), so the browser deleted its data; `signIn`: it kept it and shows the sign-in screen; `keyChanged`: `key_changed`, so it forgot only the old key, kept its data, and shows how to sign back in; sent once it has). |

Never the account id, session ids, or tokens.

### Web sign-in

These answer which way people sign a browser in to an existing account (ADR
0038 §6), how often a passkey signs in but can't unlock and what finishes it,
and where sign-in fails. They're rare: one per try on the sign-in screen.

| Event                             | When                                                                                                                                                                                                                    | Properties                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `web_sign_in_started`             | The User chose a way: Sign In with a Passkey, Use My Phone, or submitted a recovery key.                                                                                                                                | `method: passkey \| phone \| recovery`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `web_sign_in_succeeded`           | The browser opened its account session.                                                                                                                                                                                 | `method`, `after_passkey` (a passkey signed in first but couldn't unlock), `passkey_wrap: saved \| failed \| none \| pending` (after a passkey that couldn't unlock: `saved`, it unlocks next time; `failed`, the save didn't get through; `none`, it gave no PRF output; `pending`, the page reloads first and saves it then).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `web_sign_in_failed`              | A way ended without a session.                                                                                                                                                                                          | `method`, `reason`: the failure (`notSupported`, `wrongAccount` (a key or phone from another account than the passkey's), `otherAccount` (Sign In Again as another account than this browser's), `checkNeeded` (the passkey's ticket ran out before a recovery key came, with no security check done), `storage`, `signUpPending` (a web sign-up's key, of an account that may exist, is here, so another account's isn't kept), `keyHeld` (an earlier sign-up's key, beside a stage that can't be read, is here)), the browser's passkey error (`cancelled`, `timeout`, `no_credentials`, `failed`, …), the server's failure (`offline`, `unavailable`, `updateRequired`, `rateLimited`, `turnstileFailed`, `unknownAccount`, `keyRetired`, `ticketInvalid`, …) with its finer reason after a colon when it gave one (`passkeyFailed:unknown_credential`, `turnstileFailed:<code>`, the code being one of Siteverify's error codes, `action-mismatch`, `hostname-mismatch` or `unknown`, else `other`), or `credential` (the server verified another credential than the browser used); for `phone`, also the approval's (`expired`, `cancelled`, `used`, `conflict`, `badToken`, `tampered`, `offline`, `server`, …). |
| `web_sign_in_passkey_cant_unlock` | A passkey signed in but couldn't open the account key, so the screen offers the phone or the recovery key.                                                                                                              | `reason: noWraps \| noPrf \| noneOpened \| wrongKey`, `prf` (the password manager gave PRF output, so finishing saves a wrap).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `web_sign_in_that_wasnt_me`       | After a phone approved the browser, the User tapped That Wasn't Me, which signs out and erases it.                                                                                                                      | None.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `web_signed_out`                  | The User confirmed Sign Out on the web.                                                                                                                                                                                 | `source: settings \| account_menu \| app_lock`: Settings → Account, the account menu, or the web app lock screen.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `web_account_ready_stalled`       | The web's "Getting your account ready…" step, which holds onboarding until the first Cloud Sync pull, couldn't finish for now and offers Try Again. Once each time it stalls, and again if the reason it shows changes. | `reason: paused \| unreadable \| other`: the server's Cloud Sync switch is off, another device's data can't be read here, or anything else (a connection, the session).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `web_account_ready_action`        | A tap on that step.                                                                                                                                                                                                     | `action: retry \| sign_out`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

Add a Passkey on the web's "Approved by" screen sends the `passkey_add_*`
events above with `kind: add` and `source: approved_by`. It shows only while opening the session still
counts as the step-up; one started past that fails at `owner` (`owner_failed`)
or `create` (`failed`) before any passkey is made. Never the account id,
credential ids, the approving phone's name, or the recovery key.

### Step-up on the web

These answer whether the web's check before sensitive actions (ADR 0038 §8,
`docs/passkeys-protocol.md` "The shared check before sensitive actions") gets
people through, how often it can't run because the browser is offline or the
account has no passkey here, and how often that sends people to sign in again. Phones' Face ID check sends nothing new. Rare: one per
action the User starts that needs the check.

| Event               | When                                                                                                                     | Properties                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `web_step_up`       | The web's Confirm It's You sheet ended: the check passed, or the User closed it. Once per check asked.                   | `action: recovery_key \| add_passkey \| remove_passkey \| delete_data \| app_lock \| set_up_device \| approve_device \| change_account_key`; `result: passkey \| session \| cancelled \| offline \| no_passkey` or a failure (`refused`, `no_credentials`, `not_supported`, `timeout`, `rate_limited`, `update_required`, `unavailable`, `failed`) when the sheet closed on it. `session`: no tap, inside the server's window after signing in or a recent step-up. `cancelled` also when the User chose Sign In Again. |
| `web_sign_in_again` | The User chose Sign In Again on the sheet: no passkey, or none of the account's passkeys could confirm it. Once per tap. | `action` (as above): what they were doing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

Never credential ids, the RP ID, the account id, or the session.

### Web sign-up

These answer how many people create their account on the web (ADR 0038 §8),
how many of their passkeys can unlock it, where sign-up fails, and whether
people get past saving the recovery key. They're rare: one per try on Create an
Account.

| Event                            | When                                                                        | Properties                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `web_sign_up_started`            | The User tapped Create Account, with the security check passed in the page. | None.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `web_sign_up_completed`          | The account was made and this browser kept its session.                     | `prf` (the passkey can unlock the account; false: Sign-in only), `after_lost_answer` (`web/signup`'s answer was lost, and the new passkey signed in to finish).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `web_sign_up_failed`             | A try ended without an account kept here, or Finish didn't finish.          | `step: options \| key \| create \| signup \| finish`, `reason`: the failure (`paused`, `unavailable`, `rateLimited`, `turnstileFailed`, `offline` (the browser says so), `unreachable` (online, no answer), `storage`, `notSupported`, `otherTab` (another tab is signing up), `wrongPasskey` (Finish used another passkey), `notCreated` (Finish found no account; the browser starts over), `failed`), the browser's passkey prompt's code (`cancelled`, `timeout`, `already_registered`, …), the server's failure with its reason after a colon (`passkeyFailed:registration`, `turnstileFailed:<code>`, the code being one of Siteverify's error codes, `action-mismatch`, `hostname-mismatch` or `unknown`, else `other`), `options` (the creation options failed their checks), `keyPresent` (a key this sign-up didn't make is here), `keptData` (this browser keeps an account's data, or can't tell), `markUnreadable` (a stored stage can't be read, beside a key), `keyMissing` (Finish found no key in storage, or another), or `mismatch` (an answer for another account or passkey). At `finish`, `cancelled` or `timeout` is a prompt that closed (the page then names the passkey), `passkeyFailed:unknown_credential` with the stage `created` is a passkey removed since (the recovery key signs in), and `passkeyFailed:user_handle` keeps everything. |
| `web_sign_up_recovery_key_saved` | The User tapped I've Saved My Recovery Key, which lets the app open.        | None.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

Saving the key sends `recovery_key_exported` with `method: download | print |
copy`. Never the account id, the user handle or its tag, credential ids, the
key, or the recovery key.

### Account backup

These answer whether people turn on the end-to-end encrypted backup (ADR 0026
§4), why uploads fail, and whether restoring brings people's records to a new
phone. Uploads that succeed send nothing.

| Event                       | When                                                                                    | Properties                                                                                                                                                                                                                                                                 |
| --------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `account_backup_changed`    | Backup was turned on or off on this device.                                             | `enabled`, `source: settings \| restore \| tools` (`restore`: the offer after a restore), `deleted_server_copy` (when turned off: whether this device's slot was deleted too).                                                                                             |
| `account_backup_failed`     | An upload failed. Once per UTC day per reason.                                          | `reason: offline \| unavailable \| too_large \| limit \| rate_limited \| key \| unverified \| verify_later \| update \| server` (`unverified`: this device can't be verified; `verify_later`: verifying it failed for now; `update`: ww-api needs a newer app).            |
| `account_backup_deleted`    | The User deleted one slot or every slot.                                                | `scope: slot \| all`, `source: settings \| disable \| tools`.                                                                                                                                                                                                              |
| `account_restore_offered`   | The restore question showed: the account has a backup.                                  | `source: handoff \| passkey \| recovery_key \| fresh_install \| settings \| tools`, `slots` (count), `local_data` (this device already had records), `cloud_sync_older` (a Cloud Sync copy exists but is older); `cloud_sync: true`, `slots: 0` when Cloud Sync covers it. |
| `account_restore_chosen`    | The User answered it.                                                                   | `choice: replace \| combine \| skip`, `source`.                                                                                                                                                                                                                            |
| `account_restore_completed` | The restore applied.                                                                    | `mode: replace \| combine`, `slots` (read), `skipped` (from a newer app version or unreadable), `source`.                                                                                                                                                                  |
| `account_restore_failed`    | Listing or downloading failed, or no slot could be read. Nothing on the device changed. | `reason: offline \| unavailable \| newer \| unreadable \| server`, `source`.                                                                                                                                                                                               |

Never the account id, slot ids, sizes, device names, or anything from inside
a backup. Delete Buddies deleting the backup first sends no backup event.

### Set Up Another Device

These answer whether people use the QR handoff to move phones (ADR 0026), from
where, how far they get, and why it fails. One attempt sends a handful of events
at most; polling sends none.

| Event               | When                                                                                                                                                                                                                                   | Properties                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `handoff_started`   | The old phone opened a code (each new code counts), or the new phone started claiming a scanned or opened one.                                                                                                                         | `role: old \| new`, `entry: settings \| onboarding \| link \| tools`.                                                                                                                                                                                                                                                                                                                                                           |
| `handoff_claimed`   | A phone claimed the code: on the old phone when "Allow … to sign in?" shows, on the new one when it shows the code.                                                                                                                    | `role`.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `handoff_answered`  | The User on the old phone answered "Allow … to sign in?": YES (`allow`) or NO (`decline`). YES asks the device's owner first (Face ID, Touch ID, fingerprint, passcode or screen lock); a retry after a failed send doesn't ask again. | `answer: allow \| decline`; on Allow, `auth`: `device` (the owner confirmed), `none` (the device has no lock), `cancelled` or `failed`. The key is sent only for `device` and `none`.                                                                                                                                                                                                                                           |
| `handoff_completed` | The old phone saw `done`, or the new phone stored the key and told the server.                                                                                                                                                         | `role`.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `handoff_failed`    | The attempt stopped without completing.                                                                                                                                                                                                | `role`, `reason`: the protocol's (`offline`, `unavailable`, `expired`, `used`, `conflict`, `cancelled`, `badToken`, `tampered`, `noAccount`, `rateLimited`, `server`), the account session's (`unverified`: this phone can't be verified, including before Sign In with QR Code starts; `verifyLater`: verifying it failed for now; `updateRequired`), or the app's (`left`, `new_code`, `replace_declined`, `replace_failed`). |

Never the channel id, either public key, the code, the device's name or model,
the account key, or the account id. The Tools self-test sends nothing.

### Sign In on a Computer

These answer whether people sign in on the web by approving it from their phone
(ADR 0038), how often the far-away hint shows, and why approvals fail. Sent from
the phone only; one attempt sends a handful of events at most, and polling sends
none.

| Event               | When                                                                                                            | Properties                                                                                                                                                                                                                                                                                                                                         |
| ------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `approval_started`  | The phone's scanner took a computer's code (a bad scan sends nothing).                                          | `entry: settings \| tools`.                                                                                                                                                                                                                                                                                                                        |
| `approval_claimed`  | The phone claimed the code and shows "Allow this computer to sign in?".                                         | `far`: the server's far-away hint (another country or over 200 km), never the location.                                                                                                                                                                                                                                                            |
| `approval_approved` | The User tapped YES, the device's owner confirmed it, and the key reached the server.                           | `auth`: `device` (Face ID, Touch ID, fingerprint, passcode or screen lock) or `none` (the device has no lock).                                                                                                                                                                                                                                     |
| `approval_declined` | The User tapped NO.                                                                                             | None.                                                                                                                                                                                                                                                                                                                                              |
| `approval_failed`   | The attempt stopped without an answer. A cancelled or failed owner check isn't one: the User can tap YES again. | `reason`: the protocol's (`offline`, `unavailable`, `expired`, `used`: another device scanned it first, `conflict`, `cancelled`, `badToken`, `tampered`, `noAccount`, `rateLimited`, `server`), the account session's (`unsupported`, `unverified`, `verifyLater`, `updateRequired`), a code the phone refused (`damaged`), or the app's (`left`). |

Never the channel id, either public key, the code, the browser or system, the
location, the device's name, the account key, or the account id.

## Error tracking

Use `errorTracking` from `@/lib/errorTracking` for diagnostics. Feature code must
not import the provider SDK or pass provider-specific options:

```ts
errorTracking.captureException(error, { iCloudSync: 'push' })
errorTracking.captureMessage('Invalid remote payload', { level: 'warning' })
errorTracking.addBreadcrumb({
  category: 'sync',
  message: 'Upload started',
  data: { itemCount: 3 },
})
```

**Share Anonymous Crash Reports** (`crashReportsEnabled`, default on, per
device, not synced) is the User's switch in Settings → Privacy, beside and
independent of the usage switch. Data Protection Mode doesn't change it: both
send only anonymous data. `crashReportsConsent.ts` publishes it into
`errorTrackingPolicy` (`crashReportsAllowed()`), and while it's off the app
sends no `$exception` events (`before_send` and `errorTracking` both check it)
and records no exception steps, from the moment it changes. A launch that can't
read the saved choice (storage still locked) sends none. Native crashes are
captured and sent by the native SDK, never through `before_send`, and it reads
`nativeCrashes` only when it starts, so `posthogClient` reads the saved choice
from MMKV at launch (`crashReportsAtLaunch.ts`) and native capture follows a
change from the next launch. `device_storage_full` is usage and follows the
usage switch.

Exception events are scrubbed before they leave: every string in
`$exception_list` (messages, values, stack frames) and `$exception_steps`
(breadcrumbs), at any depth, loses share-link payloads and the values of any URL
query, since a failed request's URL can carry an address (`?q=…`) or a map
position (`&at=…`).

`setContext` supplies app-level metadata for JavaScript diagnostics. Native
crashes retain the native SDK's app/device metadata and mirrored breadcrumbs;
the React Native SDK does not mirror custom JavaScript context to native reports.
Reporting is disabled in development builds. The module owns expected
error filtering and failure isolation; diagnostic calls must never interrupt a
user action. Breadcrumbs provide bounded context for errors rather than creating
separate product-analytics events. Keep their data structural: no contact names,
addresses, notes, credentials, file contents, or share links.

Expected device states are filtered out, both from these calls and from
automatically captured exceptions (`shouldIgnoreError` in
`src/lib/errorTrackingPolicy.ts`): connection failures (including RevenueCat's
`NETWORK_ERROR`), location that's off, denied or can't get a fix, and a full
device (the OS's own out-of-space errors only; MMKV's `Failed to set` is still
reported, since any failed write throws it). A full device sends
`device_storage_full` instead, with no properties, once per UTC day, so it
stays visible without flooding error tracking.
Automatically captured storage-full exceptions are dropped without it, and so
are uncaught `request()` failures that were only offline, timed out or
cancelled.

iOS words transport failures in the device's language ("La conexión a internet
parece estar desactivada"), so `classifyNetworkError` reads the wrapper expo's
fetch puts around all of them (`fetch failed: UnexpectedException:`) as offline
instead of matching English text. In October 2026 these were two thirds of all
reported exceptions.

A failure that repeats on every sync or launch is reported once per UTC day per
installation and message (`allowExceptionFrequency`), which keeps the count of
people affected while a handful of installations can no longer send hundreds of
copies. Crashes (`$exception_level: fatal`) are never capped.

Native module failures reach JavaScript as a plain `Error` with no stack
frames, so error tracking can't tell them apart. The module reports them under
their code instead (`ERR_SQLITE_ERROR`, `ERR_NOTIFICATIONS_FAILED_TO_SCHEDULE`;
see `src/lib/codedError.ts`), and RevenueCat's as `PurchasesError:<code>`, so
each kind of failure gets its own issue.

PostHog is the current implementation. Provider configuration, automatic capture,
and source-map/native-symbol uploads belong to the shared implementation and
build setup, so changing providers does not require changing feature call sites.

### Sync payload reports

When a peer's sync file can't be fully read, `pullAndMerge` reports why. Each
distinct report goes out once per launch, however often the file is pulled.
Properties are field paths, codes and error names only: never values, note or
contact text, filenames or device ids. In `issues`, record keys that aren't
field names (years, months, ids) read as `*`.

| Message                                  | Properties                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `iCloudSync: dropped unreadable entries` | `fields`: the dropped records and settings as `store.list.field:code`. Also sent when the file is then rejected.                                                                                                                                                                                                                                           |
| `iCloudSync: invalid remote payload`     | `reason`: `invalid-json` (malformed or partial file), `unsafe-keys`, `invalid-frame` or `threw`. `issues` (`invalid-frame`): up to 5 distinct `path.field:code`. `step` and `error` (`threw`): the parse step that threw and the error's name, never its message. `bytes`: the file's UTF-8 length. Newer payload versions are a breadcrumb, not a report. |

### Form validation

`form_validation_failed` records the first invalid submission per mounted form, with `form` (a fixed form identifier) and `fields` (comma-separated field identifiers). This answers which forms and required inputs prevent completion. It never includes input values, custom field labels, names, notes, or other private data; successful completion uses the existing create/update events. Repeated invalid taps do not send additional events.

### Update Ready

When the launch check downloads an OTA update (or someone leaves the Update
screen after it finished downloading), the notifications tray lists Update
Ready until the app restarts into it. `pending_update_applied` (no properties)
fires when the User taps Update Now, just before the restart; the app flushes
the queue first so the restart doesn't drop it. It answers whether people take
an update right away instead of on the next cold launch: compare it with Hot
Updater Insights' downloaded-bundle reports. Dismissing the item sends nothing
of its own.

### Update delivery diagnostics

Hot Updater Insights sends operational launch, downloaded-bundle, rollback and
failure reports to the matching self-hosted Cloudflare update Worker. Reports
use the SDK's random installation ID and update/platform/channel compatibility
metadata; no account identity is assigned (the app never calls
`insights.setUser`) and no contact names, notes, addresses or service records
are sent. The update server stores no IP. Insights follows the anonymous
analytics switch: `anonymousInsights()` (`src/lib/hotUpdaterInsights.ts`) wraps
the plugin's hooks, so with usage analytics off it creates and sends no report.
Update checks and downloads don't go through those hooks and are unaffected.
Development clients and performance probes do not run the Insights plugin. These reports diagnose delivery and native rollback;
they are separate from PostHog product events and do not add a per-tap event.

Error context now uses `updateChannel` and `updateBundleId`, replacing
`expoChannel` and `expoUpdateVersion`. The bundle identifier follows Hot
Updater's public selected-update identity.
