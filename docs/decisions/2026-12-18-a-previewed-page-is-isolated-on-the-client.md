---
id: 2026-12-18-a-previewed-page-is-isolated-on-the-client
title: A previewed HTML page is isolated on the client, in two nested sandboxed frames
summary: "The rendered HTML preview is built in the browser from the file's text and mounted as `srcdoc` in two nested frames with an empty sandbox and a `default-src 'none'` policy, with link and form targets removed from the markup; no route serves the file as a live document."
decided: 2026-12-18
status: accepted
requirements: [017-rendered-html-preview, 100-loopback-only-service]
research: []
---

# A previewed HTML page is isolated on the client, in two nested sandboxed frames

## The question

[017](../requirements/017-rendered-html-preview.md) asks for an HTML file shown
as a page that runs no script, sends no request and cannot reach the explorer.
Where is that page document created, and what enforces each of the three?

## Decided

**The client builds the document.** The panel holds the file's text, from
`GET /api/fs/preview` or, for a file longer than the preview window, from a
fetch of `GET /api/fs/raw`
([the whole-page decision](2026-12-18-a-rendered-page-is-read-whole.md)).
`src/lib/isolatedPage.ts` turns that text into a `srcdoc` string, and
`RenderedPagePreview` mounts it. The server gains no route, and the raw endpoint
keeps its attachment headers for `.html`.

**Three mechanisms enforce the isolation**, measured in Chromium 158:

| Mechanism | What it stops |
|---|---|
| `sandbox=""` on both frames | Script, form submission, popups, navigation of the explorer's page, meta refresh, and access to the explorer's origin. |
| `default-src 'none'` policy in both frames, with inline styles and `data:` media allowed | Every subresource request. The copy in the outer frame also governs where the inner frame may navigate. |
| Removal of link and form targets from the markup | A click changing anything. It also removes `preconnect` and `dns-prefetch` links. |

The outer frame exists for the second row. A sandboxed frame may still navigate
itself, so a plain `<a href>` in a single sandboxed frame sends a request. The
policy checked for that navigation belongs to the document that embeds the
frame. With the outer frame in place the request is blocked.

The third row is needed because a blocked navigation still replaces the page
with the browser's error page, and 017 requires that a link click does not
navigate the preview. The markup is parsed again after the removal, and it is
accepted only when a parse finds nothing left to remove, because crafted markup
can produce a link on its second parse only. Every parse reads the exact string
the frame receives, with the doctype and the policy in front. A NUL byte is
replaced by U+FFFD before the first parse, because the browser makes that
replacement when it reads the page out of the `srcdoc` attribute. Without it,
the check and the frame parsed different strings, and in a parser that follows
the HTML standard a crafted page kept a live `preconnect` and a live link.
Chromium 158 showed neither for that page. A page checked
without that doctype is parsed in quirks mode, where a `<table>` does not close
an open `<p>`, and a crafted page then kept a live `preconnect` and a live link.

## Rejected

- **A server route that serves the page with a sandboxing header.** It would be a
  URL at which a browser navigation receives the file as a live document, which
  017 rules out. It also leaves frame self-navigation open.
- **One sandboxed frame without the outer one.** A link click sends a request if
  the markup removal ever misses a link.
- **A `frame-src` policy on the explorer's own page.** An embedding host owns
  that page, and the PDF preview loads a frame from the raw endpoint.
- **Rendering the sanitized markup into the explorer's DOM.** The page's styles
  would apply to the explorer, and one missed element would run in its origin.
- **`allow-same-origin` without `allow-scripts`**, so that the explorer could
  cancel clicks inside the frame. The page would then be a document in the
  explorer's origin.

## Consequences

- An anchor in the page has no `href`, so page styles written for `a:link` or
  `a[href]` do not match. The default link appearance is restored by a rule with
  zero specificity.
- The explorer receives no key events while the page holds the keyboard.
- Allowing script or sibling resources later means a new record with its own
  threat statement.
