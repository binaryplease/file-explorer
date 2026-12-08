---
id: 018-reveal-in-file-manager
title: The context menu reveals the right-clicked entry in the OS file manager
summary: "Right-clicking a file, a directory or the root line offers a verb that opens the operating system's file manager on that entry; today the menu only copies paths."
status: planned
rank: 18
tags: [client, server, tree, api]
blocks: []
blocked_by: []
research: []
decisions: [2026-07-20-the-origin-is-the-security-boundary]
conventions: [never-hide-a-control, affordances-adjacent, descriptive-names]
shipped: null
updated: 2026-12-08
---

# The context menu reveals the right-clicked entry in the OS file manager

## Current behaviour

Right-clicking an entry row or the tree's root line opens a menu with three
verbs (`openEntryMenu` in `src/components/TreeView.tsx`). The first is the OS
"open" gesture: **Open file** on a file row opens the file with its default
application, and **Open folder** on a directory row or the root line opens
that directory itself in the file manager. A file row, and every other row that
is not a directory, also carries **Open folder** as its second item, which
opens the directory the row sits in, as its own window, with nothing selected
(`openActionsForRow` in `src/lib/openVerb.ts`). `Copy path` and
`Copy relative path` follow. Both open verbs call `POST /api/fs/open` (`server/routes/filesystem.ts`),
which accepts a file or a directory, through `openEntryWithDefaultApplication`
in `src/lib/api.ts`. No verb shows an entry *selected inside its parent*, which
is what this record asks for. The `POST /api/fs/reveal` endpoint that
[004](004-host-app-endpoints.md) specifies has no route at HEAD.

Revealing an entry spawns a process on the machine that runs the server, from a
request to the unauthenticated API, so this record touches the same exposure as
`open`.

## Desired outcome

Right-clicking a file, a directory or the root line offers a verb that opens the
operating system's file manager on that entry.

## Done when

On macOS, choosing the verb from the context menu of a file row, a directory row
and the root line each opens Finder showing that entry, the two copy verbs still
work, and `mise run typecheck` and `mise run test` stay green.

## Relation to other records

- [004-host-app-endpoints](004-host-app-endpoints.md) specifies the `reveal`
  endpoint and its per-platform launchers; this record is the menu verb that
  uses it. The `exists` half of 004 is not needed here.
- [011-command-palette-verbs](011-command-palette-verbs.md) lists reveal among
  the palette's first verbs; this record covers the context menu only.

## Out of scope

- A palette entry or a keyboard shortcut for the verb, which belong to
  [011](011-command-palette-verbs.md).
- The menu's **Open file** and **Open folder** verbs, which shipped separately
  and do not reveal the entry. A file opens in its default application, a
  directory opens as its own window in the file manager, and a file row's
  **Open folder** opens the file's directory without selecting the file. This record adds the reveal verb beside them and leaves them as
  they are.

## Note

- The file manager opens on the machine that runs the server. A browser on
  another machine sees nothing open there; a later record would have to decide
  what the verb shows in that deployment.
- **Open folder** already opens a directory as its own window, so this
  record's verb shows a directory selected inside its parent. A reveal that
  fails (no launcher on `PATH`) reports its reason in the menu's notice, the
  way a failed copy or a failed open does today.
