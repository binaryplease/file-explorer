# Changelog

Notable changes to `file-explorer`, newest first. **Breaking** marks a change to
something outside this process depends on — the `exports` specifiers a host
imports, or a path a running daemon already holds.

This file lives under `docs/` rather than at the repository root because release
notes for a rename have to quote the name that was renamed away from, and
[`015-product-identifiers-match-the-repository-name`](requirements/015-product-identifiers-match-the-repository-name.md)
makes `git grep -l binp- | grep -v '^docs/'` returning nothing the standing check
that no *live* identifier carries the old prefix. `docs/` is this repository's
committed knowledge, so a changelog is at home here; moving it to the root would
break that check for the sake of a filename convention.

## Unreleased

- **An HTML file previews as a rendered page.** Selecting an `.html` or `.htm`
  file shows the page in the preview panel. The `rendered` switch in the panel
  header shows its highlighted source instead; it is the switch markdown already
  uses, and one stored setting governs both. The page runs no script, loads
  nothing from the network, and has no access to the explorer's page, storage or
  API. Its links and forms do nothing when clicked. A page that depends on script
  or on sibling CSS and image files therefore renders incomplete. The page is
  rendered from the whole file, without a truncation banner; a file above 32 MiB
  is not rendered, and the panel says so. The source view still reads the first
  1 MiB / 4 000 lines. A click inside the page gives it the keyboard
  and lights the divider; a click on a tree row returns the keyboard to the tree.
  `GET /api/fs/raw` still serves `.html` as a download.
- **The preview panel renders images up to 64 MiB.** The ceiling was 12 MiB,
  so a 13 MB photo showed "Image too large to render in the panel — open it to
  view it." instead of the image. `IMAGE_MAX_BYTES` in
  `server/services/preview.ts` is now `64 * 1024 * 1024`; an image above it
  still answers `kind: 'too-large'` with that note. The preview response itself
  is unchanged in cost: it reads only the file's size, and the browser fetches
  the bytes from `GET /api/fs/raw` after the panel has painted.
- **Breaking — `POST /api/fs/open` accepts only a JSON body, and the
  right-click menu offers "Open file" and "Open folder".** On a file row
  the context menu's first item is **Open file**, which opens the file with its
  default application, and the second is **Open folder**, which opens the
  directory the file sits in, in the OS file manager. That directory is the
  row's parent in the tree: a file directly under the served root opens the
  root, and a symlink row opens the folder that holds the link, not the folder
  that holds its target. On a directory row and on the tree's root line the
  menu has one **Open folder**, which opens that directory itself. Both verbs
  run on the machine that runs the server: `open` on macOS, `xdg-open` on
  Linux. `Copy path` and `Copy relative path` stay below them. An entry that
  cannot be opened keeps **Open file**, disabled, with the reason printed under
  it: a symlink that points outside the served root, or a socket, FIFO, device
  or broken link. Its **Open folder** stays enabled, because the folder it sits
  in is inside the tree. The panel-foot notice that acknowledges a copy also acknowledges
  an open, and a failed open shows the server's reason there for six seconds.
  `POST /api/fs/open` now accepts a directory as well as a file: a directory
  that used to answer 400 `not a file` now opens in the file manager. The
  response gains `kind` (`file` or `directory`). An entry that is neither
  answers 400. A launcher that cannot be spawned, or that exits non-zero within
  1.5 s (`xdg-open` exits 3 when no application handles the type), answers 500
  with its reason appended to `error`; before, only a failed spawn was
  reported, and a launcher that exited with an error answered 200.
  **The route no longer accepts a request from another site.** It used to
  parse urlencoded and multipart bodies, which any web page can send to the
  loopback server without a CORS preflight, so a page the user visited could
  make the server launch a path. It now answers 415 to any body that is not
  `application/json`, and 403 to a request whose `Origin` is neither the
  explorer's own nor listed in `EXPLORER_ALLOWED_ORIGINS`. **A client that
  posted form data must switch to an `application/json` body**, and a page on
  another origin that calls the route must be listed in
  `EXPLORER_ALLOWED_ORIGINS`; a non-browser client that sends JSON without an
  `Origin` header is unaffected. Confinement is unchanged: confined, a
  path outside the root answers 400 and a symlink escaping it answers 403, for
  directories exactly as for files. The shared schemas are renamed from
  `OpenFileRequestSchema`/`OpenFileResultSchema` to
  `OpenEntryRequestSchema`/`OpenEntryResultSchema`, and the client helper from
  `openFileWithDefaultApplication` to `openEntryWithDefaultApplication`.

- **The standalone explorer fills the whole browser viewport.** It used to
  render as a centred window card capped at 1080×720, with rounded corners, a
  drop shadow, a gradient backdrop and three window dots in the title bar. That
  card is now behind a URL flag: open the page with `?mockup=1` to get it back
  for product screenshots. The flag works in `mise run dev` and in the
  production build without a rebuild, and is not stored anywhere. Navigating
  keeps it in the URL, because moving the focus now rewrites only the `path`
  parameter. The title bar keeps the root path, the broot credit and the theme
  toggle in both layouts. The embedded mount is unchanged.

- **Breaking — `childCount` leaves the listing, and directories of tens of
  thousands of entries no longer hang the explorer.** `GET /api/fs/list` no
  longer counts each subdirectory's entries — that was one `readdir` per
  subdirectory, most of a large listing's cost — so every `childCount` on a
  listing is now `null`. The counts are served by the new
  `GET /api/fs/child-counts?path=…`, confined exactly like the listing. The
  explorer fetches them after the tree paints and cancels them on navigate-away;
  screen-fit auto-open waits for them and fills exactly as before. On the
  stress fixture the listing went from ~104–117ms to ~33–47ms. **Anything else
  reading `childCount` from a listing** must now request the counts too.
  The tree now renders only the rows the viewport can show, plus a margin,
  with spacers keeping the scrollbar the length of the whole listing, so every
  entry still stays reachable by scrolling and by keyboard. Names are sorted
  once per listing with one shared collator. Building a collator on every
  comparison was what made the old sort take seconds. Entering a ~74 000-entry
  `/tmp` went from ~37–43s to ~0.4–0.56s to paint, and an arrow-key move from
  5–10s to a single frame. Moving the focus up past the top edge keeps the
  focused row in view. Entering a huge directory is still ~4× over its
  ~100ms budget. See
  [013](requirements/013-large-directory-listing-performance.md).

- **broot is credited by name, by author and by link.** The tool this explorer
  is modelled on was named 232 times across the repository, linked 4 times, and
  its author — Denys Séguret ([Canop](https://github.com/Canop)) — was named
  nowhere. `README.md` now opens on the line "a **broot-inspired, high-speed Bun
  file explorer**" and carries a **Credits — broot** section listing what
  was borrowed and where it landed, the title bar carries a permanent
  *inspired by broot* link, `bfe help` closes with the same credit, and
  `THIRD-PARTY-NOTICES.md` names the author and restates that no broot code is
  copied. No behaviour change: MIT imposes no attribution duty on a
  re-implementation, and this credit is voluntary.

- **The monospace face is now Fira Code, self-hosted.** `--font-mono` previously
  named a stack of fonts the *machine* might have (`ui-monospace`, JetBrains
  Mono, SF Mono, …), so the explorer's metrics — and its column alignment —
  differed per viewer. `@fontsource-variable/fira-code` (OFL-1.1, wght axis only,
  7 `.woff2` subsets, +124K in `dist/client/`) now ships with the build and the
  old stack stays behind it as the fallback. The latin subset is preloaded from
  the document head, so the tree paints in Fira Code rather than painting in the
  system fallback and reflowing. The app sets **no ligature rules at all** — Fira
  Code's ligatures, and every other face's, render exactly as their designers
  shipped them. **Embedding hosts:** importing `file-explorer/theme.css` gives
  you the token, not the font files — add
  `@fontsource-variable/fira-code/wght.css` to your own build to get the intended
  face, or the mounted surface falls back to your system's monospace as before.
  The preload is emitted by this repository's own client build, so a host that
  wants it adds its own.
- **Breaking — the package is now named `file-explorer`, matching the
  repository, so the two published import specifiers moved with it:
  `binp-file-explorer/mount` and `binp-file-explorer/theme.css` became
  `file-explorer/mount` and `file-explorer/theme.css`.** An embedding host must
  update both; there is no compatibility alias. The `bfe` command is unchanged —
  the convention behind the rename binds the artifact, not the executable.
- The daemon's pid, state, log-directory and log-file paths moved with the
  package name (`$XDG_RUNTIME_DIR/file-explorer.pid`,
  `…/file-explorer.state.json`, `~/.local/share/file-explorer/`,
  `~/.local/share/file-explorer/file-explorer.log`). **No action needed:** the
  first `bfe daemon …` or `bfe status` after upgrading adopts a daemon still
  running under the old paths — taking over its pid and state and moving its logs
  across — and says on stdout what it did.
- The two `localStorage` keys moved to `file-explorer:theme` and
  `file-explorer:view-settings`. No data migration: a missing theme key falls
  back to the system preference and a missing view-settings key falls back to the
  defaults, which is what a first visit already gets.
- The Nix derivation, the `nix run` alias, the NixOS module
  (`services.file-explorer`), its systemd unit and its default service user were
  renamed to match. A host running the module through `nixosModules.default`
  needs its `services.binp-file-explorer.*` options renamed to
  `services.file-explorer.*`.
- **The third-party notices no longer overstate what the fonts' licence asks of
  you.** `THIRD-PARTY-NOTICES.md` said an OFL-1.1 §3 Reserved Font Name stopped a
  modified font from keeping the name "Inter" — and the Fira Code entry inherited
  the claim. It does not: §3 binds only names "specified as such after the
  copyright statement(s)", and neither font's `LICENSE` specifies any. Anyone who
  read the 0.1.0 notices before redistributing a modified Inter was working from
  a stricter rule than the licence imposes. Corrected in the notices and in the
  same claim repeated in `docs/requirements/012-publication-readiness.md`.

## 0.1.0 — 2026-09-09

- First public release: broot-style navigation, ranked server-side fuzzy search,
  bounded in-place previews, the on-demand `bfe` CLI with its daemon lifecycle,
  and a Nix flake shipping both a package and a hardened NixOS module.
