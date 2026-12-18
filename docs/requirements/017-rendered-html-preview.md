---
id: 017-rendered-html-preview
title: An HTML page previews as a rendered page, isolated from the explorer's origin
summary: "Selecting an `.html`/`.htm` file shows the page rendered in the preview panel, with its source one toggle away; the page runs no script, loads nothing from the network, and has no access to the explorer's origin, and it never delays the listing or search."
status: shipped
rank: 17
tags: [preview, client, security]
blocks: []
blocked_by: []
research: []
decisions: [2026-07-20-the-preview-is-the-viewer, 2026-07-20-the-origin-is-the-security-boundary, 2026-12-18-a-previewed-page-is-isolated-on-the-client, 2026-12-18-a-rendered-page-is-read-whole]
conventions: [never-hide-a-control, affordances-adjacent, share-the-invariant, descriptive-names]
shipped: 2026-12-18
updated: 2026-12-18
---

# An HTML page previews as a rendered page, isolated from the explorer's origin

## Current behaviour

**Shipped 2026-12-18.** Selecting an `.html` or `.htm` file shows the rendered
page. The `rendered` switch in the preview header turns it into highlighted
source, and the same stored setting governs markdown.

- **`src/lib/isolatedPage.ts`** builds the frame's `srcdoc` from the text of the
  file. It removes scripts, `<link>`, `<base>`, `meta[http-equiv]`
  and every link, form and embed target, and it puts a `default-src 'none'`
  policy ahead of the page. The threat and the layers are stated there and in
  [the isolation decision](../decisions/2026-12-18-a-previewed-page-is-isolated-on-the-client.md).
- **`src/components/RenderedPagePreview.tsx`** mounts it in an `<iframe
  sandbox="">` and reports to the panel when the page takes or returns the
  keyboard.
- **The server is unchanged.** The raw endpoint still serves `.html` and `.htm`
  as an attachment, and the route tests now cover both and an upper-case
  extension.
- **The page is rendered from the whole file**, without a truncation banner and
  without a click. A file that fits the preview window (1 MiB / 4 000 lines) is
  rendered from the preview response. For a longer one,
  `src/components/WholePagePreview.tsx` fetches the file from `GET /api/fs/raw`
  after the preview has arrived, and aborts that read when the selection moves.
  A file above 32 MiB is not rendered, and the panel says so. The reasons are in
  [the whole-page decision](../decisions/2026-12-18-a-rendered-page-is-read-whole.md).
  The source view keeps the window, its banner and **load whole file**.

Verified in Chromium 158 against a production build, with a page carrying every
element named under "Done when", plus `preconnect`, a meta refresh, a nested
frame, CSS imports and inline event handlers. The page sent no request on load
or after its links and submit button were clicked. The same page opened without
isolation made 12 requests. The click and focus checks also passed in Firefox
160. The click checks in Chromium ran with its process isolation for sandboxed
frames switched off, because automated clicks do not take effect inside such a
frame otherwise.

The whole-file read was checked in Chromium 158 against a production build, with
a 5.8 MB page whose line 313 is one embedded image of 5.7 MB. The page was
complete about 0.55 s after the selection, with its last line present and no
banner, and it sent no request. The main thread was held for about 0.12 s of
that time. With the read held open, an arrow key moved the selection in 3 ms,
and the page was discarded.

Limits:

- While the page holds the keyboard, `ctrl/cmd-←` does not reach the explorer. A
  click on the tree returns the keyboard.
- Links to a fragment inside the page are inert too.
- The file is decoded as UTF-8 whatever charset it declares, as in the source
  view.
- In a file that fits the preview window, a tab is rendered as four spaces, as
  in the source view, so tab-aligned text in a `<pre>` can look different than in
  a browser. A longer file keeps its tabs.
- A small file can block the explorer's tab. The page is parsed on the main
  thread, and the browser's parser recreates unclosed formatting tags in every
  later paragraph. A crafted 5.5 KB file became about 160 000 elements and
  blocked the tab for 13.7 s in Chromium 158. An ordinary 1 MB page took 0.1 s,
  6 MiB of dense table markup 0.8 s, and 32 MiB of it, the largest size rendered,
  4.4 s. Parsing in chunks with an element limit would close this and is not
  built.
- Chromium's autofill service may send Google hashed descriptions of the form
  fields on screen, including those of a previewed page. The browser makes that
  request, and the explorer's own search field triggers it without a preview.

## Behaviour before this record

An `.html` or `.htm` file previews as source text. The shared language detector
maps both extensions to `html` (`shared/language.ts:47-48`), so the server
returns a `text` preview and the panel shows it with Shiki highlighting. The
panel has one rendered text view, markdown (`isMarkdownPreview`,
`src/components/PreviewPanel.tsx:455-457`); no other text kind renders.

The raw-byte endpoint serves an `.html` file with `Content-Disposition:
attachment`, `X-Content-Type-Options: nosniff` and `Content-Security-Policy:
sandbox; default-src 'none'` (`server/routes/filesystem.ts:60-63`, `117-128`).
Only a `.pdf` is served `inline`. The comment above those headers states the
threat: an HTML file rendered as a document in the explorer's own origin can
call the unauthenticated read API same-origin and read anything the server can
read, which is the whole filesystem in the default unconfined mode. This record
therefore touches an injection surface and the read API's exposure.

## Desired outcome

Selecting an `.html` or `.htm` file shows the page rendered in the preview
panel, in a context that cannot run script, cannot load anything from the
network, and cannot reach the explorer's DOM, storage or `/api/*`.

## Done when

With an `.html` file selected, the panel shows the rendered page by default and
its highlighted source one toggle away; a test page carrying an inline
`<script>`, a remote `<img>`/`<link>`, a `fetch('/api/fs/list')`, an external
`<a href>` and a `<form action>` shows its markup while the browser records no
script execution and no network request initiated by the page, to `/api` or to
any other host, also after its link and its submit button are clicked; and after
a click inside the page the seam shows that the preview holds focus, and one
click on a tree row makes the arrow keys move the tree selection again.
`mise run typecheck` and `mise run test` stay green.

## Behaviour this record binds

- **The origin is the boundary.** Per
  [the origin decision](../decisions/2026-07-20-the-origin-is-the-security-boundary.md)
  and [100-loopback-only-service](100-loopback-only-service.md), the rendered
  page never runs as a document in the explorer's origin.
- **Links and forms in the page are inert.** A link click or a form submit
  inside the rendered page navigates neither the explorer's page, nor the
  preview, nor a new tab, and sends no request.
- **Focus while the page holds the keyboard.** A click inside the rendered page
  gives the page the keyboard, so the tree's keys stop reaching the explorer.
  The seam then shows that the preview holds focus, as
  [006](006-preview-panel.md) requires, and one click on the tree returns the
  keyboard to the tree.
- **Direct navigation stays a download.** Opening an `.html` file's raw URL in
  the address bar still downloads it under the existing attachment hardening.
  Rendering in the panel adds no route by which a browser navigation receives
  the file as a live same-origin document.
- **Source is one toggle away** (`never-hide-a-control`). The render/source
  switch sits in the preview header beside the kind badges
  (`affordances-adjacent`). It is the same switch markdown uses, so one setting
  and one control govern both kinds (`share-the-invariant`).
- **Responsiveness principle** (`AGENTS.md`,
  [101-performance-budgets](101-performance-budgets.md)). The listing and search
  never wait on the page. The page renders after the tree has painted, a page
  still loading when the selection moves is discarded, and a page whose bytes
  cannot be read (a read error, or a file removed after it was selected) shows a
  one-line reason in the panel instead of an empty frame.

## Relation to other records

- [002-preview-parity](002-preview-parity.md) requires the preview to render
  what a file is; this record is the HTML kind of that work. Its markdown path
  escapes inline HTML on purpose. This record leaves that rule alone: HTML
  embedded in a markdown file stays escaped.
- [006-preview-panel](006-preview-panel.md) is the panel this renders in. Its
  click behaviour is unchanged; its focus-at-the-seam rule extends to a rendered
  page that holds the keyboard, as bound above.
- [008-publish-to-a-share-service](008-publish-to-a-share-service.md) also acts
  on HTML files, as a verb that uploads them. This record is local viewing only
  and sends nothing off the machine; neither record depends on the other.
- [102-theme-token-model](102-theme-token-model.md) themes the panel chrome
  around the page. The page keeps its own styling and is not re-themed.

## Out of scope

- Running the page's script, and loading its relative resources (sibling CSS,
  images, scripts). The page renders from its own markup alone, so a page that
  depends on either renders unstyled or incomplete.
- Opening a relative link from the rendered page as an entry in the tree, as
  [014](014-relative-links-in-rendered-markdown.md) does for markdown.

## Note

- The preview reads a bounded window (1 MiB / 4 000 lines,
  [002](002-preview-parity.md)). Whether the rendered view takes the window or
  the whole file was left open at first, and the first build took the window. It
  was settled on 2026-12-18 in favour of the whole file.
- `.xhtml` and `.svg` are not mapped to `html` today and are not covered here.
  An opt-in for script in an opaque origin, or for sibling resources, would be a
  later record, each with its own threat statement.
