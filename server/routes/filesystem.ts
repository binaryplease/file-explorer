import { Elysia } from 'elysia'
import { basename } from 'node:path'
import { Readable } from 'node:stream'
import type { FilesystemService } from '../services/filesystem'
import {
  formatListingTimingLine,
  toServerTimingHeader,
  type ListingTiming,
} from '../services/listing-timing'
import { createLaunchRequestGuard } from '../services/launch-request-guard'
import { failureStatusAndMessage } from './failures'
import {
  DirectoryChildCountsSchema,
  DirectoryListingSchema,
  FilesystemErrorSchema,
  ListDirectoryQuerySchema,
  OpenEntryRequestSchema,
  OpenEntryResultSchema,
  ReadFileQuerySchema,
} from '../../shared/filesystem.schema'
import { SearchSubtreeQuerySchema, SearchSubtreeResultSchema } from '../../shared/search.schema'

// Confinement is configurable (`EXPLORER_CONFINE`, off by default for
// local-machine use), and every endpoint's escape behaviour follows it. Said
// once here rather than four times below.
const CONFINEMENT_NOTE =
  'When confinement is enabled (`EXPLORER_CONFINE`), paths that escape the served root — ' +
  'lexically, or through a symlink pointing outside it — are rejected with 400/403. ' +
  'Unconfined (the default for local-machine use) the root is only the starting anchor: ' +
  'absolute paths outside it resolve, and `path` may itself be absolute.'

// --- Raw-response hardening ---
//
// `GET /api/fs/raw` serves arbitrary bytes from the filesystem with a
// content type inferred from the extension. Left alone, an `.html` or `.svg`
// file inside the served tree becomes a *document in the explorer's own
// origin* when navigated to directly, and its script can then call the rest of
// the read API same-origin (no CORS to stop it) and exfiltrate anything the
// server can read — the whole filesystem in the default unconfined mode.
//
// Three headers close that, and all three are kept because they fail
// independently:
//
//   - `X-Content-Type-Options: nosniff` — the extension-derived type is the
//     final word; a text file whose bytes look like markup cannot be
//     re-classified into something renderable.
//   - `Content-Disposition: attachment` — the decisive one. Disposition is
//     consulted only for *navigation* responses (Fetch's "process response end
//     of body" / the download check), so it turns direct navigation into a
//     download while leaving subresource loads untouched: `<img src>` never
//     looks at this header, which is why the preview panel keeps rendering.
//     That asymmetry is exactly the split we want — the preview path is a
//     subresource, the attack path is a navigation.
//   - `Content-Security-Policy: sandbox; default-src 'none'` — defence in
//     depth for any context that renders the bytes anyway (a browser ignoring
//     disposition, an iframe embed added later). `sandbox` with no
//     `allow-scripts`/`allow-same-origin` drops the document into an opaque
//     origin with scripting off, so even a rendered HTML/SVG file has no
//     origin to attack from. A resource's own CSP does not govern the page
//     embedding it, so this cannot affect `<img>` rendering either.
const RAW_RESPONSE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "sandbox; default-src 'none'",
} as const

// The one exception to the attachment-download rule: a PDF is served inline so
// the preview panel's `<iframe>` renders it. It is safe precisely where an
// HTML/SVG file is not: `nosniff` forces the browser to treat the bytes as
// `application/pdf`, so they can never be re-interpreted as a scriptable
// same-origin document — the attack the hardening above exists to stop — and
// the built-in PDF viewer runs the document isolated from the explorer origin
// (no DOM, no same-origin fetch). So the `sandbox` CSP that neutralises a
// rendered markup document is dropped here (it would only blank the viewer);
// `default-src 'none'` stays as defence in depth, the viewer needing no
// subresources of its own, and `nosniff` remains the load-bearing guard.
const INLINE_PDF_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'",
} as const

function isInlinePdf(entryBasename: string): boolean {
  return entryBasename.toLowerCase().endsWith('.pdf')
}

// `filename="..."` carries the basename for the response. Quotes, backslashes
// and control characters (a newline would let a crafted name inject a header)
// are stripped or escaped; the RFC 5987 `filename*` form carries the exact
// name for non-ASCII basenames, which the bare `filename` cannot express.
function contentDispositionFor(
  dispositionType: 'attachment' | 'inline',
  entryBasename: string,
): string {
  const isControlCharacter = (character: string) => {
    const characterCode = character.charCodeAt(0)
    return characterCode < 32 || characterCode === 127
  }
  const withoutControlCharacters = Array.from(entryBasename).filter(
    (character) => !isControlCharacter(character),
  )
  const quotedAsciiFallback = withoutControlCharacters
    .map((character) => {
      if (character.charCodeAt(0) > 126) return '_'
      if (character === '"' || character === '\\') return `\\${character}`
      return character
    })
    .join('')
  const exactName = withoutControlCharacters.join('')
  return `${dispositionType}; filename="${quotedAsciiFallback}"; filename*=UTF-8''${encodeURIComponent(exactName)}`
}

export function attachmentDispositionFor(entryBasename: string): string {
  return contentDispositionFor('attachment', entryBasename)
}

// The full set of raw-response headers for one entry: every byte carries the
// attachment-download hardening except a PDF, which is served inline for the
// preview iframe (see `INLINE_PDF_SECURITY_HEADERS`).
function rawResponseHeadersFor(entryBasename: string): Record<string, string> {
  if (isInlinePdf(entryBasename)) {
    return {
      ...INLINE_PDF_SECURITY_HEADERS,
      'Content-Disposition': contentDispositionFor('inline', entryBasename),
    }
  }
  return {
    ...RAW_RESPONSE_SECURITY_HEADERS,
    'Content-Disposition': attachmentDispositionFor(entryBasename),
  }
}

// Factory per `factory-services`, and the seam a host app mounts: the routes take
// their filesystem service as an argument instead of importing the process-wide
// singleton, so `app.use(createFilesystemRoutes({ filesystemService }))` can
// anchor a plugin instance at any root without reconstructing the server.
// `server/index.ts` passes the config-wired singleton; standalone behaviour is
// unchanged.
export function createFilesystemRoutes(options: {
  filesystemService: FilesystemService
  // Where a per-listing timing line goes, or null for no logging — the second
  // half of the optimization gate in
  // `docs/requirements/101-performance-budgets.md`. A callback rather than a
  // config read, so the routes stay mountable by a host app that has no say
  // over this process's environment. `server/index.ts` supplies the console
  // writer when `EXPLORER_TIMING` is set.
  listingTimingLog?: ((line: string) => void) | null
  // The Origins besides the explorer's own that may call `POST /api/fs/open`
  // (`EXPLORER_ALLOWED_ORIGINS`, the same list that gets CORS). Empty by
  // default, so only the explorer's own page can make the server launch.
  allowedOrigins?: string[]
}) {
  const { filesystemService } = options
  const listingTimingLog = options.listingTimingLog ?? null
  const launchRequestGuard = createLaunchRequestGuard({
    allowedOrigins: options.allowedOrigins ?? [],
  })

  // Every listing reports what it cost, logged or not: `Server-Timing` is read
  // natively by browser devtools, so the budget is observable from the network
  // panel without restarting the server behind a flag.
  const reportListingTiming = (
    relativePath: string,
    timing: ListingTiming,
    responseHeaders: Record<string, string | number | undefined>,
    operation = 'list',
  ): void => {
    responseHeaders['Server-Timing'] = toServerTimingHeader(timing, operation)
    if (listingTimingLog !== null)
      listingTimingLog(formatListingTimingLine(relativePath, timing, operation))
  }

  return new Elysia()
    // The launch guard for `POST /api/fs/open`, run on the raw request before
    // Elysia parses or validates the body: a route-level `beforeHandle` runs
    // after validation, so a refused content type would answer 422 instead of
    // 415, and a hostile body would be parsed first.
    .onRequest(({ request, set }) => {
      if (request.method !== 'POST' || new URL(request.url).pathname !== '/api/fs/open') return
      const refusal = launchRequestGuard.refusalFor(request)
      if (refusal === null) return
      set.status = refusal.statusCode
      return { error: refusal.message }
    })
    .get(
      '/api/fs/list',
      async ({ query, status, set }) => {
        const result = await filesystemService.listDirectory(query.path)
        if (!result.ok) {
          const { statusCode, message } = failureStatusAndMessage(result.reason, query.path)
          return status(statusCode, { error: message })
        }
        reportListingTiming(result.listing.relativePath, result.timing, set.headers)
        return result.listing
      },
      {
        query: ListDirectoryQuerySchema,
        response: {
          200: DirectoryListingSchema,
          400: FilesystemErrorSchema,
          403: FilesystemErrorSchema,
          404: FilesystemErrorSchema,
        },
        detail: {
          tags: ['filesystem'],
          summary: 'List a directory',
          description:
            'Lists one directory of the served filesystem, relative to the served root ' +
            '(`EXPLORER_ROOT`, defaulting to the home directory of the user running the ' +
            'server). Every listing carries a `Server-Timing` header reporting what it cost — ' +
            'the `readdir`, `.gitignore` and per-entry phases, plus the number of entries, ' +
            'stats, child readdirs and realpaths behind them — so a listing that misses its ' +
            'budget says why. Every `childCount` is null: counts are served by ' +
            `\`GET /api/fs/child-counts\` after the listing. ${CONFINEMENT_NOTE}`,
        },
      },
    )
    .get(
      '/api/fs/child-counts',
      async ({ query, request, status, set }) => {
        // Enrichment: the client fires this after the tree has painted and
        // aborts it on navigate-away, which stops the counting server-side.
        const result = await filesystemService.countChildEntries(query.path, request.signal)
        if (!result.ok) {
          const { statusCode, message } = failureStatusAndMessage(result.reason, query.path)
          return status(statusCode, { error: message })
        }
        reportListingTiming(
          result.childCounts.relativePath,
          result.timing,
          set.headers,
          'childcounts',
        )
        return result.childCounts
      },
      {
        query: ListDirectoryQuerySchema,
        response: {
          200: DirectoryChildCountsSchema,
          400: FilesystemErrorSchema,
          403: FilesystemErrorSchema,
          404: FilesystemErrorSchema,
        },
        detail: {
          tags: ['filesystem'],
          summary: 'Count the entries of each subdirectory',
          description:
            'The `childCount` of every subdirectory of one directory — what `GET /api/fs/list` ' +
            'leaves null, because counting costs one `readdir` per subdirectory. Addressed and ' +
            'confined exactly like the listing: a path the listing refuses is refused here with ' +
            'the same status, and a symlink escaping the root is never followed or counted (it ' +
            'is absent from the result). Aborting the request stops the counting. Carries a ' +
            `\`Server-Timing\` header like the listing. ${CONFINEMENT_NOTE}`,
        },
      },
    )
    .get(
      '/api/fs/search',
      async ({ query, request, status }) => {
        const result = await filesystemService.searchSubtree(query.path, {
          pattern: query.pattern,
          showHidden: query.showHidden,
          showGitignored: query.showGitignored,
          limit: query.limit,
          // Typing a new character aborts the previous request; the walk stops
          // with it (broot's Dam, in HTTP form).
          abortSignal: request.signal,
        })
        if (!result.ok) {
          const { statusCode, message } = failureStatusAndMessage(result.reason, query.path)
          return status(statusCode, { error: message })
        }
        return result.result
      },
      {
        query: SearchSubtreeQuerySchema,
        response: {
          200: SearchSubtreeResultSchema,
          400: FilesystemErrorSchema,
          403: FilesystemErrorSchema,
          404: FilesystemErrorSchema,
        },
        detail: {
          tags: ['filesystem'],
          summary: 'Fuzzy-search a subtree',
          description:
            'Recursively fuzzy-searches entry names under a directory of the served filesystem, ' +
            "re-engineered from broot's search-driven tree builder: a breadth-first walk gathers " +
            'up to 10× `limit` scored matches within a ~900ms budget, then trims to the ' +
            'best-scoring `limit` matches plus the ancestor directories connecting them to the ' +
            'searched root. Hidden (dot) and gitignored entries are pruned unless the ' +
            'corresponding toggle is set. Aborting the request cancels the walk.',
        },
      },
    )
    .get(
      '/api/fs/raw',
      async ({ query, status }) => {
        const result = await filesystemService.openReadableFile(query.path)
        if (!result.ok) {
          const { statusCode, message } = failureStatusAndMessage(result.reason, query.path)
          return status(statusCode, { error: message })
        }
        const rawResponseHeaders = rawResponseHeadersFor(basename(result.absolutePath))
        // Unconfined: unchanged. Bun.file streams the bytes and infers the
        // content type from the extension — a raw byte-serving endpoint
        // (download/preview). The explorer's own "open" hands the file to the OS
        // default application via POST /api/fs/open instead.
        //
        // Wrapped in a Response only to attach the hardening headers above; the
        // BunFile is still the body, so the bytes stream and are never buffered.
        // The inferred Content-Type rides along with it untouched.
        if (result.handle === null) {
          return new Response(Bun.file(result.absolutePath), { headers: rawResponseHeaders })
        }
        // Confined: the bytes come from the descriptor whose containment was
        // verified, never from a fresh lookup of the path — so a path component
        // swapped for an escaping symlink after the check cannot change what is
        // served. `Bun.file(fd)` would stream from the descriptor too, but Bun
        // never closes a descriptor it did not open, so it leaks one per
        // request; `createReadStream({ autoClose: true })` closes on both normal
        // end and client abort. Still a stream — no full-file buffering.
        //
        // Content-Type and Content-Length are set explicitly because a
        // descriptor carries neither a name nor, to Bun, a length. The type is
        // the same extension inference as above (`Bun.file(path).type` reads no
        // bytes and never touches the disk), and the length is the fstat of the
        // validated handle.
        return new Response(
          // `node:stream/web`'s ReadableStream and the global one are the same
          // object at runtime but distinct nominal types to TypeScript.
          Readable.toWeb(
            result.handle.createReadStream({ autoClose: true }),
          ) as unknown as ReadableStream<Uint8Array>,
          {
            headers: {
              ...rawResponseHeaders,
              'Content-Type': Bun.file(result.absolutePath).type,
              'Content-Length': String(result.sizeBytes),
            },
          },
        )
      },
      {
        query: ReadFileQuerySchema,
        detail: {
          tags: ['filesystem'],
          summary: 'Serve a file',
          description:
            'Streams one file of the served filesystem, relative to the served root, with a ' +
            'content type inferred from the extension, for download or preview. Served with ' +
            '`X-Content-Type-Options: nosniff`, `Content-Disposition: attachment` and a ' +
            "`Content-Security-Policy: sandbox; default-src 'none'` so that browser-executable " +
            'content (HTML, SVG) downloads instead of rendering as a document in the ' +
            'explorer origin. Subresource loads such as `<img src>` ignore the disposition, ' +
            'so inline image preview is unaffected. A `.pdf` is the one exception: it is served ' +
            "`inline` with a `default-src 'none'` policy (no `sandbox`) so the preview panel's " +
            '`<iframe>` renders it, which is safe because `nosniff` forbids the bytes being ' +
            're-interpreted as a scriptable same-origin document and the built-in PDF viewer ' +
            `runs isolated from the explorer origin. ${CONFINEMENT_NOTE}`,
        },
      },
    )
    .post(
      '/api/fs/open',
      async ({ body, status }) => {
        const result = await filesystemService.openEntry(body.path)
        if (!result.ok) {
          if (result.reason === 'open-failed') {
            return status(500, {
              error:
                `failed to open with the default application: ${body.path} ` +
                `(${result.launcherMessage})`,
            })
          }
          const { statusCode, message } = failureStatusAndMessage(result.reason, body.path)
          return status(statusCode, { error: message })
        }
        return { opened: true, path: result.relativePath, kind: result.kind }
      },
      {
        body: OpenEntryRequestSchema,
        response: {
          200: OpenEntryResultSchema,
          400: FilesystemErrorSchema,
          403: FilesystemErrorSchema,
          404: FilesystemErrorSchema,
          415: FilesystemErrorSchema,
          500: FilesystemErrorSchema,
        },
        detail: {
          tags: ['filesystem'],
          summary: 'Open a file or a directory with the OS launcher',
          description:
            'Opens one entry of the served filesystem on the machine hosting the explorer: a ' +
            'file with the operating system default application (the desktop double-click ' +
            'gesture), a directory in the OS file manager (Finder on macOS, the desktop default ' +
            'file manager through `xdg-open` on Linux). The response `kind` says which happened. ' +
            'The explorer is a local-only, loopback tool, so that machine is the user running ' +
            `it. ${CONFINEMENT_NOTE} The body must be \`application/json\` (anything else ` +
            'yields 415), and a request whose `Origin` is neither the explorer itself nor listed ' +
            'in `EXPLORER_ALLOWED_ORIGINS` yields 403, so another site cannot trigger a launch. ' +
            'An entry that is neither a file nor a directory (FIFO, ' +
            'socket, device) yields 400. A launcher that cannot be spawned, or that exits ' +
            'non-zero within its first 1.5 s, yields 500 with its reason in `error`.',
        },
      },
    )
}
