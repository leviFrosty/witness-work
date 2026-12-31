---
status: accepted
supersedes: [0036]
---

# Home shortcuts and wide sidebar navigation

## Context

ADR 0036 kept Map inside Contacts, put a Buddies row under Schedule's title, and
kept a bottom tab bar capped at five tabs. As Territories arrived as a fifth
bottom tab, the compact tab bar grew crowded beside the `+` Quick Action button,
while Schedule's header carried a Buddies row unrelated to calendar switching.
Meanwhile, wide layouts with a persistent sidebar (`hasSidebar`, iPad and
desktop web) had ample room to give Map and Territories first-class top-level
navigation instead of burying Map behind a Contacts toggle or pushing
Territories onto the root stack.

## Decision

1. **Four-tab bottom bar with circular `+`.** On compact layouts (`!hasSidebar`),
   `DEFAULT_TAB_ORDER` holds four primary tabs (`Home`, `Contacts`, `Progress`,
   `Schedule`) inside the capsule bar alongside the circular `+` (`Quick Action`)
   accessory button. `Territories` leaves the bottom tab bar so every tab label
   retains comfortable spacing.
2. **Home shortcut cards for Territories and Buddies.** On compact layouts
   (`!hasSidebar`), `HomeScreen` renders `TerritoriesShortcutCard` and
   `BuddiesShortcutCard` as a two-column shortcut row (stacking vertically at
   accessibility text sizes) that opens the `Territories` and `Buddies` stack
   screens. When the sidebar is present (`hasSidebar`), those Home shortcut cards
   are omitted because both destinations live directly in the sidebar.
3. **Grouped wide sidebar with separate `Map` and `Territories` tabs.** When
   `hasSidebar` is true, `HomeTabStack` exposes `Map`, `Territories`, `Buddies`,
   and `Settings` as tab routes, and `TabBar` groups destinations into labelled
   sections (`Home`; Field: `Contacts`, `Map`, `Territories`; Reporting:
   `Progress`; Planning: `Schedule`, `Buddies`, and `Tools` when developer tools
   are enabled; footer: account, `Settings`, and `Add`). `NavigationTabBar`
   strips `SIDEBAR_ONLY_TABS` (`Map`, `Territories`) from the compact bar.
4. **Contacts stays list-only on wide; `List | Map` lives in `RootHeader` on
   compact.** `ContactsTabScreen` passes `view='list'` when `hasSidebar` is true
   and redirects `view: 'map'` navigation to the `Map` tab, keeping wide Contacts
   a dedicated list–detail split. On compact layouts, `ContactsScreen` places the
   `List | Map` `ContactsViewToggle` inside `RootHeader` directly below the
   title. If a window narrows from wide to compact while on `Map` or
   `Territories`, `MapTabScreen` redirects to `Contacts` with `view: 'map'` and
   `TerritoriesTabScreen` pushes the `Territories` stack screen.
5. **Schedule drops its Buddies row.** `ScheduleScreen` removes the Buddies row
   from under its title, keeping only the `ScheduleViewToggle` in `RootHeader`
   and buddy calendar markers/day-sheet items in context. Buddies is reached
   from its Home shortcut card on compact, its sidebar tab on wide, and the
   Profile overlay.

## Consequences

- Compact navigation stays at four tabs plus the circular `+`, while Territories
  and Buddies remain one tap away from Home with live status subtitles and
  waiting badges.
- Wide layouts give Field destinations (`Contacts`, `Map`, `Territories`)
  dedicated sidebar rows without duplicating a `List | Map` toggle in Contacts
  or shortcut cards on Home.
- Schedule's header is focused strictly on calendar views, partially superseding
  ADR 0036's placement of Buddies under Schedule's title and `List | Map` below
  Contacts search.
