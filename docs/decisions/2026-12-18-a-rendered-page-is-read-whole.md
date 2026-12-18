---
id: 2026-12-18-a-rendered-page-is-read-whole
title: A rendered HTML page is read whole from the raw endpoint, or not rendered
summary: "An HTML file that continues past the preview window is fetched whole from `GET /api/fs/raw` for its rendered view, up to 32 MiB; above that the panel states the reason, and a page is never rendered from part of its file."
decided: 2026-12-18
status: accepted
requirements: [017-rendered-html-preview, 002-preview-parity, 101-performance-budgets]
research: []
---

# A rendered HTML page is read whole from the raw endpoint, or not rendered

## The question

The preview response is bounded at 1 MiB / 4 000 lines, or 8 MiB / 40 000 lines
on request, and it drops a line that crosses the byte limit. A 5.8 MB page with
one embedded image on line 313 therefore rendered as its first 18 KB.
[017](../requirements/017-rendered-html-preview.md) left open whether the
rendered view takes that window or the whole file. Where does the whole file
come from, and what bounds the read?

## Decided

**The client fetches the file from `GET /api/fs/raw`** when the preview response
reports a cut. A page that fits the window is rendered from the preview response
and takes no second request. The raw endpoint streams the file, so the server
neither buffers nor splits it, and a listing is not held up. The fetch starts
after the preview has arrived and is aborted when the selection moves.

**A page above 32 MiB is not rendered**, and the panel says so
(`PAGE_MAX_BYTES`, `src/components/WholePagePreview.tsx`). The limit exists
because the responsiveness principle in `AGENTS.md` rules out unbounded preview
reads. It is lower than the 64 MiB for images because a page is parsed on the
main thread. Isolating a page, measured in Chromium 158:

| File | Main thread |
|---|---|
| 5.8 MB, mostly one embedded image | 0.06 s |
| 6 MiB of table markup with a link per row | 0.8 s |
| 16 MiB of the same markup | 2.0 s |
| 32 MiB of the same markup | 4.4 s |

## Rejected

- **A larger budget on `GET /api/fs/preview`.** The server would split the file
  into lines, validate them and serialize them in one synchronous step, and
  other requests wait during that step. The client would validate every line
  again.
- **No limit.** A multi-gigabyte `.html` file would be read into the tab's
  memory because the selection passed over it.
- **Rendering the first part above the limit.** That is the cut this decision
  removes.

## Consequences

- The fetched text takes the same path through `src/lib/isolatedPage.ts` as a
  preview's. The preview service shows a file as binary when the part it reads
  holds a NUL byte, and the raw endpoint has no such check, so a NUL after the
  first 1 MiB reaches the isolation step. That step replaces it
  ([the isolation decision](2026-12-18-a-previewed-page-is-isolated-on-the-client.md)).
- The raw endpoint keeps its attachment headers, which apply to navigations and
  not to a fetch.
- The limit is checked against the size in the preview response. A file that
  grows between that response and the fetch is read at its new size.
- The source view of an HTML file keeps the bounded read and its banner.
