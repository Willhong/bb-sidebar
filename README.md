# BB Sidebar

A stable thread list for [bb](https://github.com/get-bb/bb). Threads stay where you put them while status, snooze, and settle actions remain close at hand.

![BB Sidebar in light mode](docs/screenshots/sidebar-light.jpeg)

![BB Sidebar in dark mode](docs/screenshots/sidebar-dark.jpeg)

![BB Sidebar empty state](docs/screenshots/sidebar-empty.jpeg)

## Features

- Manual ordering plus Recent activity, Date created, and Project sort modes, stored in the plugin database so every window and device agrees
- Subtle project grouping for projects with multiple active threads
- Pinned, Active, Inactive, Snoozed, Parked, and Settled shelves
- Project filtering
- Automatic project icons with custom overrides
- Expandable child-thread indicators with running and attention states, with the child menu pinned inside the visible viewport on phones
- Live status, branch, pull request, and provider details
- Workspace port discovery, hover-card details, and optional browser links
- Configurable inactive-thread and automatic cleanup rules
- Optional Working shelf that hides running threads, including parents of running sub-threads, until they finish or need you, inspired by T3 Code's "Hide threads while working"
- Native bb navigation, split, rename, archive, and delete flows
- Project submenu on thread cards for settings, rename, local paths, and removal
- Regenerate a thread title from its last three accepted user messages

## Install

```sh
bb plugin install git:https://github.com/yusuf8834/bb-sidebar.git
```

Then choose **BB Sidebar** under **Settings > Appearance > Sidebar**.

## Development

```sh
npm install
npm run build
bb plugin install path:. --yes
```

## This fork

This is a fork of [yusuf8834/bb-sidebar](https://github.com/yusuf8834/bb-sidebar) with two changes carried over from [bb-plugin-t3sidebar](https://github.com/SawyerHood/bb-plugin-t3sidebar):

- The active sort mode is stored on the server and published on the `active-sort` channel, so a second window or device picks it up instead of keeping its own `localStorage` choice. The value a browser stored before this change is handed up once, so upgrading does not reset the list.
- On a compact viewport the child-thread menu is placed against `visualViewport` and the safe-area insets instead of hanging off the trigger, so it cannot run off the left edge or under a notch, keyboard, or home bar.

## Credits

This project includes code adapted from [bb-plugin-t3sidebar](https://github.com/SawyerHood/bb-plugin-t3sidebar). Its MIT copyright notice remains in [LICENSE](LICENSE).

The sidebar design and interactions are directly inspired by [T3 Code](https://github.com/pingdotgg/t3code), which is also released under the MIT License. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for details.

Park threads while waiting on someone else. Use **Park thread** in the context menu and **Resume** when ready. Parked threads have no timer and are excluded from automatic cleanup. Opening one leaves it parked; new thread activity brings it back to Active.

Use **Parent** in a thread's context menu to search threads in the same project, choose a parent, or select **None** to remove it. The current parent is checked; the thread itself and its descendants are excluded.

## Pokémon catches

With [Willhong’s Pokémon fork](https://github.com/Willhong/sawyer-plugins/tree/main/plugins/pokemon) installed, manual settle notifies `pokemon.catchSettledThread` after saving the shelf change. The Pokémon plugin verifies the settled state and awards each visible top-level thread at most one catch across settle and archive. Catch delivery runs in the background and failures never block settling.
