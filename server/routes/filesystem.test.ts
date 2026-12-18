import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readdirSync } from 'node:fs'
import { mkdtemp, mkdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Elysia } from 'elysia'
import { createFilesystemService } from '../services/filesystem'
import { attachmentDispositionFor, createFilesystemRoutes } from './filesystem'

// A served root holding exactly the file kinds that made `GET /api/fs/raw`
// dangerous: markup the browser would happily execute if it were allowed to
// render it as a document in the explorer's own origin.
let servedRoot: string
let application: ReturnType<typeof createHardenedApplication>

beforeAll(async () => {
  servedRoot = await realpath(await mkdtemp(join(tmpdir(), 'bfe-raw-headers-')))
  await mkdir(servedRoot, { recursive: true })
  await writeFile(
    join(servedRoot, 'evil.html'),
    '<script>fetch("/api/fs/list?path=/").then((response) => response.text())</script>',
  )
  await writeFile(
    join(servedRoot, 'evil.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  )
  await writeFile(join(servedRoot, 'evil.htm'), '<script>1</script>')
  await writeFile(join(servedRoot, 'EVIL-UPPER.HTML'), '<script>1</script>')
  // A one-pixel GIF: the preview panel's happy path, and the load that must
  // keep working after the hardening.
  await writeFile(
    join(servedRoot, 'pixel.gif'),
    Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
  )
  // A PDF: the one raw byte served `inline` for the preview iframe, so it must
  // NOT carry the attachment/sandbox hardening the markup files above do.
  await writeFile(
    join(servedRoot, 'report.pdf'),
    Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1'),
  )
  await writeFile(join(servedRoot, 'quote"and\\slash.txt'), 'awkward name')
  await writeFile(join(servedRoot, 'rapport-café.txt'), 'non-ascii name')

  application = createHardenedApplication(servedRoot)
})

// The routed instance carries its route table in its type, so it is named by
// inference rather than by the bare `Elysia` annotation.
function createHardenedApplication(rootAbsolutePath: string) {
  return new Elysia().use(
    createFilesystemRoutes({
      filesystemService: createFilesystemService({ rootAbsolutePath }),
    }),
  )
}

afterAll(async () => {
  await rm(servedRoot, { recursive: true, force: true })
})

function requestRaw(relativePath: string): Promise<Response> {
  return application.handle(
    new Request(`http://localhost/api/fs/raw?path=${encodeURIComponent(relativePath)}`),
  )
}

describe('GET /api/fs/raw hardening', () => {
  test('serves executable markup as a non-renderable attachment', async () => {
    const response = await requestRaw('evil.html')

    expect(response.status).toBe(200)
    // The three headers that, together, stop the file becoming a same-origin
    // document with script access to the rest of the read API.
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(response.headers.get('Content-Security-Policy')).toBe("sandbox; default-src 'none'")
    expect(response.headers.get('Content-Disposition')).toStartWith('attachment;')
    // Never `inline` — that is the disposition that renders.
    expect(response.headers.get('Content-Disposition')).not.toContain('inline')
    // Still the real bytes, unmodified: this is a byte-serving endpoint.
    expect(await response.text()).toContain('<script>')
  })

  // The panel renders these files as pages, from the preview response. The raw
  // URL must not become a second way to do that: opened in the address bar, it
  // downloads (docs/requirements/017-rendered-html-preview.md).
  test.each(['evil.html', 'evil.htm', 'EVIL-UPPER.HTML'])(
    'downloads %s when it is opened directly',
    async (pageName) => {
      const response = await requestRaw(pageName)

      expect(response.status).toBe(200)
      expect(response.headers.get('Content-Disposition')).toStartWith('attachment;')
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
      expect(response.headers.get('Content-Security-Policy')).toBe("sandbox; default-src 'none'")
    },
  )

  test('applies the same hardening to SVG', async () => {
    const response = await requestRaw('evil.svg')

    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(response.headers.get('Content-Security-Policy')).toBe("sandbox; default-src 'none'")
    expect(response.headers.get('Content-Disposition')).toStartWith('attachment;')
  })

  test('keeps the extension-inferred content type and streams the body', async () => {
    const response = await requestRaw('pixel.gif')

    // `<img src>` needs a usable image content type; nosniff makes the inferred
    // type binding, so losing it here would break the preview panel.
    expect(response.headers.get('Content-Type')).toContain('image/gif')
    // A body that is still a stream, not a buffered string.
    expect(response.body).not.toBeNull()
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0)
  })

  test('carries the entry basename in the disposition filename', async () => {
    const response = await requestRaw('evil.html')

    expect(response.headers.get('Content-Disposition')).toContain('filename="evil.html"')
  })

  test('serves a PDF inline so the preview iframe renders it', async () => {
    const response = await requestRaw('report.pdf')

    expect(response.status).toBe(200)
    // `nosniff` stays load-bearing: it forbids the bytes being re-interpreted as
    // anything but `application/pdf`, which is what makes inline serving safe.
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(response.headers.get('Content-Type')).toContain('application/pdf')
    // Inline — the disposition that lets the `<iframe>` render instead of
    // downloading — and never the `sandbox` that would blank the viewer.
    expect(response.headers.get('Content-Disposition')).toStartWith('inline;')
    expect(response.headers.get('Content-Disposition')).toContain('filename="report.pdf"')
    expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'none'")
    expect(response.headers.get('Content-Security-Policy')).not.toContain('sandbox')
  })
})

// The confined-mode check/use gap: `resolveFile` verified containment and
// handed back a *path string*, which the raw route then re-opened. An attacker
// with write access to the served tree could swap a path component for a
// symlink pointing out of the root in between, so the bytes served came from
// the escaping target rather than from the entry that passed the check. The
// endpoint now serves the descriptor it validated, so the swap has nothing left
// to poison.
describe('GET /api/fs/raw confined-mode check/use gap', () => {
  let confinedRoot: string
  let outsideRoot: string
  let confinedApplication: ReturnType<typeof createHardenedApplication>

  beforeAll(async () => {
    const temporaryParent = await realpath(await mkdtemp(join(tmpdir(), 'bfe-toctou-')))
    confinedRoot = join(temporaryParent, 'served')
    outsideRoot = join(temporaryParent, 'outside')
    await mkdir(join(confinedRoot, 'swappable'), { recursive: true })
    await mkdir(outsideRoot, { recursive: true })
    await writeFile(join(confinedRoot, 'swappable', 'note.txt'), 'INSIDE CONTENT')
    await writeFile(join(outsideRoot, 'note.txt'), 'OUTSIDE SECRET')
    await writeFile(join(outsideRoot, 'target.txt'), 'OUTSIDE SECRET')
    await symlink(join(outsideRoot, 'target.txt'), join(confinedRoot, 'escaping-link.txt'))
    confinedApplication = createHardenedApplication(confinedRoot)
  })

  afterAll(async () => {
    await rm(join(confinedRoot, '..'), { recursive: true, force: true })
  })

  function requestConfinedRaw(relativePath: string): Promise<Response> {
    return confinedApplication.handle(
      new Request(`http://localhost/api/fs/raw?path=${encodeURIComponent(relativePath)}`),
    )
  }

  test('serves the checked bytes when a path component is swapped after the check', async () => {
    // The response resolves — the descriptor is open and verified — but its body
    // has not been read yet. This is exactly the window the old code lost.
    const response = await requestConfinedRaw('swappable/note.txt')
    expect(response.status).toBe(200)

    // The swap: the directory that was walked is replaced by a symlink out of
    // the served root, so `swappable/note.txt` now names `outside/note.txt`.
    await rename(join(confinedRoot, 'swappable'), join(confinedRoot, 'swappable.real'))
    await symlink(outsideRoot, join(confinedRoot, 'swappable'))
    try {
      // Re-opening by path at this point would serve the out-of-confinement file.
      expect(await realpath(join(confinedRoot, 'swappable', 'note.txt'))).toBe(
        join(outsideRoot, 'note.txt'),
      )
      // The descriptor is what is streamed, so the bytes are still the ones that
      // passed containment.
      expect(await response.text()).toBe('INSIDE CONTENT')
    } finally {
      // Restore even on failure, so one broken assertion cannot cascade into
      // every later test in this block.
      await rm(join(confinedRoot, 'swappable'))
      await rename(join(confinedRoot, 'swappable.real'), join(confinedRoot, 'swappable'))
    }
  })

  test('refuses a symlink whose target leaves the root', async () => {
    const response = await requestConfinedRaw('escaping-link.txt')

    expect(response.status).toBe(403)
    expect(await response.text()).not.toContain('OUTSIDE SECRET')
  })

  test('keeps the streamed body, inferred type and length of a contained file', async () => {
    const response = await requestConfinedRaw('swappable/note.txt')

    expect(response.headers.get('Content-Type')).toContain('text/plain')
    expect(response.headers.get('Content-Length')).toBe(String('INSIDE CONTENT'.length))
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(response.headers.get('Content-Disposition')).toContain('filename="note.txt"')
    expect(response.body).not.toBeNull()
    expect(await response.text()).toBe('INSIDE CONTENT')
  })

  test('reports a directory as not-a-file rather than opening it for bytes', async () => {
    const response = await requestConfinedRaw('swappable')

    expect(response.status).toBe(400)
  })

  test('reports a missing entry as not-found', async () => {
    const response = await requestConfinedRaw('nope.txt')

    expect(response.status).toBe(404)
  })

  test('does not leak a descriptor per served request', async () => {
    const descriptorsBefore = openDescriptorCount()
    for (let requestIndex = 0; requestIndex < 20; requestIndex++) {
      await (await requestConfinedRaw('swappable/note.txt')).arrayBuffer()
    }
    // Bun never closes a descriptor it did not open, so streaming a raw
    // `Bun.file(fd)` would leak one per request; the read stream closes it.
    expect(openDescriptorCount()).toBeLessThan(descriptorsBefore + 20)
  })
})

// Descriptors this process holds open, used to catch a per-request leak. Linux
// only; elsewhere the check degrades to a no-op rather than a false failure.
function openDescriptorCount(): number {
  try {
    return readdirSync('/proc/self/fd').length
  } catch {
    return 0
  }
}

describe('attachmentDispositionFor', () => {
  test('escapes quotes and backslashes in the quoted form', () => {
    expect(attachmentDispositionFor('quote"and\\slash.txt')).toContain(
      'filename="quote\\"and\\\\slash.txt"',
    )
  })

  test('carries non-ASCII names in the RFC 5987 form and degrades the fallback', () => {
    const disposition = attachmentDispositionFor('rapport-café.txt')

    expect(disposition).toContain('filename="rapport-caf_.txt"')
    expect(disposition).toContain("filename*=UTF-8''rapport-caf%C3%A9.txt")
  })

  test('drops control characters so a crafted name cannot inject a header', () => {
    const disposition = attachmentDispositionFor('inject\r\nX-Evil: yes.txt')

    expect(disposition).not.toContain('\r')
    expect(disposition).not.toContain('\n')
    expect(disposition).toContain('filename="injectX-Evil: yes.txt"')
  })
})

// The reporting half of the optimization gate in
// `docs/requirements/101-performance-budgets.md`: every listing says what it
// cost, on the response itself, so a budget miss is visible in a browser's
// network panel without restarting the server behind a flag.
describe('GET /api/fs/list reports its own timing', () => {
  function requestListing(relativePath: string): Promise<Response> {
    return application.handle(
      new Request(`http://localhost/api/fs/list?path=${encodeURIComponent(relativePath)}`),
    )
  }

  test('carries a Server-Timing header naming the phases and the syscalls', async () => {
    const response = await requestListing('')
    expect(response.status).toBe(200)
    const serverTiming = response.headers.get('Server-Timing') ?? ''
    for (const metricName of ['list', 'readdir', 'ignore', 'describe']) {
      expect(serverTiming).toMatch(new RegExp(`\\b${metricName};dur=\\d`))
    }
    for (const metricName of ['entries', 'dirs', 'stats', 'childreaddirs', 'realpaths']) {
      expect(serverTiming).toMatch(new RegExp(`\\b${metricName};desc="\\d+"`))
    }
  })

  test('reports the entry count the listing actually returned', async () => {
    const response = await requestListing('')
    const listing = await response.json()
    const entriesMetric = /\bentries;desc="(\d+)"/.exec(
      response.headers.get('Server-Timing') ?? '',
    )
    expect(entriesMetric).not.toBeNull()
    expect(Number(entriesMetric![1])).toBe(listing.entries.length)
  })

  test('a refused listing carries no timing, having done no work to report', async () => {
    const response = await requestListing('../escape')
    expect(response.status).toBe(400)
    expect(response.headers.get('Server-Timing')).toBeNull()
  })

  test('the timing log is off unless a writer is supplied', async () => {
    const loggedLines: string[] = []
    const loggingApplication = new Elysia().use(
      createFilesystemRoutes({
        filesystemService: createFilesystemService({ rootAbsolutePath: servedRoot }),
        listingTimingLog: (line) => loggedLines.push(line),
      }),
    )
    await application.handle(new Request('http://localhost/api/fs/list?path='))
    expect(loggedLines).toHaveLength(0)

    await loggingApplication.handle(new Request('http://localhost/api/fs/list?path='))
    expect(loggedLines).toHaveLength(1)
    expect(loggedLines[0]).toContain('list . ')
    expect(loggedLines[0]).toContain('entries')
  })
})

// The listing's enrichment twin: the counts the listing no longer computes,
// served on their own request so the listing never waits on them.
describe('GET /api/fs/child-counts', () => {
  let countedRoot: string
  let countingApplication: ReturnType<typeof createHardenedApplication>

  beforeAll(async () => {
    countedRoot = await realpath(await mkdtemp(join(tmpdir(), 'bfe-child-counts-')))
    await mkdir(join(countedRoot, 'two-children', 'nested'), { recursive: true })
    await writeFile(join(countedRoot, 'two-children', 'file.txt'), 'file')
    await writeFile(join(countedRoot, 'not-a-directory.txt'), 'file')
    countingApplication = createHardenedApplication(countedRoot)
  })

  afterAll(async () => {
    await rm(countedRoot, { recursive: true, force: true })
  })

  function requestChildCounts(relativePath: string): Promise<Response> {
    return countingApplication.handle(
      new Request(`http://localhost/api/fs/child-counts?path=${encodeURIComponent(relativePath)}`),
    )
  }

  test('counts every subdirectory, and only subdirectories', async () => {
    const response = await requestChildCounts('')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      relativePath: '',
      childCounts: [{ name: 'two-children', childCount: 2 }],
    })
  })

  test('leaves every childCount on the listing itself null', async () => {
    const response = await countingApplication.handle(
      new Request('http://localhost/api/fs/list?path='),
    )
    const listing = await response.json()
    for (const entry of listing.entries) expect(entry.childCount).toBeNull()
  })

  test('reports its own timing under its own name', async () => {
    const serverTiming = (await requestChildCounts('')).headers.get('Server-Timing') ?? ''
    expect(serverTiming).toMatch(/\bchildcounts;dur=\d/)
    expect(serverTiming).toContain('childreaddirs;desc="1"')
  })

  test('refuses what the listing refuses, with the same status', async () => {
    expect((await requestChildCounts('../escape')).status).toBe(400)
    expect((await requestChildCounts('missing')).status).toBe(404)
    expect((await requestChildCounts('not-a-directory.txt')).status).toBe(400)
  })
})

// The route that spawns a process from an unauthenticated request. The launcher
// is a recorder, so these assertions cover the HTTP shape and the confinement
// answers without starting a real application.
describe('POST /api/fs/open', () => {
  let openRoot: string
  let outsideOfOpenRoot: string
  let launchedPaths: string[]
  let openApplication: ReturnType<typeof createOpenApplication>

  function createOpenApplication(
    launchDefaultApplication: (targetAbsolutePath: string) => Promise<void>,
    routeOptions: { allowedOrigins?: string[]; confine?: boolean } = {},
  ) {
    return new Elysia().use(
      createFilesystemRoutes({
        filesystemService: createFilesystemService({
          rootAbsolutePath: openRoot,
          confine: routeOptions.confine ?? true,
          launchDefaultApplication,
        }),
        allowedOrigins: routeOptions.allowedOrigins ?? [],
      }),
    )
  }

  function recordingLaunch(targetAbsolutePath: string): Promise<void> {
    launchedPaths.push(targetAbsolutePath)
    return Promise.resolve()
  }

  beforeAll(async () => {
    const scratchDirectory = await realpath(await mkdtemp(join(tmpdir(), 'bfe-open-')))
    openRoot = join(scratchDirectory, 'served')
    outsideOfOpenRoot = join(scratchDirectory, 'outside')
    await mkdir(join(openRoot, 'folder'), { recursive: true })
    await mkdir(outsideOfOpenRoot, { recursive: true })
    await writeFile(join(openRoot, 'folder', 'note.txt'), 'note')
    await symlink(outsideOfOpenRoot, join(openRoot, 'escaping-folder'))
    launchedPaths = []
    openApplication = createOpenApplication(async (targetAbsolutePath) => {
      launchedPaths.push(targetAbsolutePath)
    })
  })

  afterAll(async () => {
    await rm(join(openRoot, '..'), { recursive: true, force: true })
  })

  function requestOpen(
    application: ReturnType<typeof createOpenApplication>,
    requestedPath: string,
  ): Promise<Response> {
    return application.handle(
      new Request('http://localhost/api/fs/open', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: requestedPath }),
      }),
    )
  }

  test('opens a directory inside the root', async () => {
    launchedPaths = []
    const response = await requestOpen(openApplication, 'folder')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ opened: true, path: 'folder', kind: 'directory' })
    expect(launchedPaths).toEqual([join(openRoot, 'folder')])
  })

  test('opens a file inside the root', async () => {
    launchedPaths = []
    const response = await requestOpen(openApplication, 'folder/note.txt')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ opened: true, path: 'folder/note.txt', kind: 'file' })
    expect(launchedPaths).toEqual([join(openRoot, 'folder', 'note.txt')])
  })

  test('refuses a directory outside the root with 400', async () => {
    launchedPaths = []
    const response = await requestOpen(openApplication, '../outside')
    expect(response.status).toBe(400)
    expect((await response.json()).error).toContain('escapes the served root')
    expect(launchedPaths).toEqual([])
  })

  test('refuses a symlink to a directory leaving the root with 403', async () => {
    launchedPaths = []
    const response = await requestOpen(openApplication, 'escaping-folder')
    expect(response.status).toBe(403)
    expect((await response.json()).error).toContain('symlink pointing outside the served root')
    expect(launchedPaths).toEqual([])
  })

  // The cross-site scenarios from the security review: a page on another site
  // submits a form, which a browser sends without a CORS preflight. The Host
  // header is the explorer's own, because the browser sets it.
  const crossSiteHeaders = {
    host: 'localhost:3000',
    origin: 'https://attacker.example',
    'sec-fetch-site': 'cross-site',
  }

  function sendOpen(
    application: ReturnType<typeof createOpenApplication>,
    headers: Record<string, string>,
    body: BodyInit,
  ): Promise<Response> {
    return application.handle(
      new Request('http://localhost:3000/api/fs/open', { method: 'POST', headers, body }),
    )
  }

  test('refuses a cross-site urlencoded form with 415, confined or not', async () => {
    for (const confine of [false, true]) {
      launchedPaths = []
      const application = createOpenApplication(recordingLaunch, { confine })
      const response = await sendOpen(
        application,
        { ...crossSiteHeaders, 'content-type': 'application/x-www-form-urlencoded' },
        'path=%2Ftmp',
      )
      expect(response.status).toBe(415)
      expect(launchedPaths).toEqual([])
    }
  })

  test('refuses a urlencoded form naming a folder inside the root with 415', async () => {
    launchedPaths = []
    const response = await sendOpen(
      openApplication,
      { ...crossSiteHeaders, 'content-type': 'application/x-www-form-urlencoded' },
      'path=folder',
    )
    expect(response.status).toBe(415)
    expect(launchedPaths).toEqual([])
  })

  // Elysia matches `/api/fs/open/` to the same handler, so the guard has to
  // hold there too — the bypass the re-verify found.
  test('refuses a cross-site urlencoded form sent to the trailing-slash path with 415', async () => {
    launchedPaths = []
    const response = await createOpenApplication(recordingLaunch, { confine: false }).handle(
      new Request('http://localhost:3000/api/fs/open/', {
        method: 'POST',
        headers: { ...crossSiteHeaders, 'content-type': 'application/x-www-form-urlencoded' },
        body: 'path=%2Ftmp',
      }),
    )
    expect(response.status).toBe(415)
    expect(launchedPaths).toEqual([])
  })

  test('refuses JSON from a foreign Origin sent to the trailing-slash path with 403', async () => {
    launchedPaths = []
    const response = await createOpenApplication(recordingLaunch, { confine: false }).handle(
      new Request('http://localhost:3000/api/fs/open/', {
        method: 'POST',
        headers: { ...crossSiteHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ path: '/tmp' }),
      }),
    )
    expect(response.status).toBe(403)
    expect(launchedPaths).toEqual([])
  })

  test('refuses every path variant Elysia routes to the handler', async () => {
    const application = createOpenApplication(recordingLaunch, { confine: false })
    for (const requestPath of ['/api/fs/open', '/api/fs/open/', '/api/fs/open?x=1', '/api/fs/./open']) {
      launchedPaths = []
      const response = await application.handle(
        new Request(`http://localhost:3000${requestPath}`, {
          method: 'POST',
          headers: { ...crossSiteHeaders, 'content-type': 'application/x-www-form-urlencoded' },
          body: 'path=%2Ftmp',
        }),
      )
      expect(response.status).not.toBe(200)
      expect(launchedPaths).toEqual([])
    }
  })

  test('refuses a cross-site multipart form with 415', async () => {
    launchedPaths = []
    const formData = new FormData()
    formData.set('path', '/tmp')
    const response = await sendOpen(
      createOpenApplication(recordingLaunch, { confine: false }),
      crossSiteHeaders,
      formData,
    )
    expect(response.status).toBe(415)
    expect(launchedPaths).toEqual([])
  })

  test('refuses a JSON body sent as text/plain with 415', async () => {
    launchedPaths = []
    const response = await sendOpen(
      createOpenApplication(recordingLaunch, { confine: false }),
      { ...crossSiteHeaders, 'content-type': 'text/plain' },
      JSON.stringify({ path: '/tmp' }),
    )
    expect(response.status).toBe(415)
    expect(launchedPaths).toEqual([])
  })

  test('refuses a JSON request from a foreign Origin with 403', async () => {
    launchedPaths = []
    const response = await sendOpen(
      createOpenApplication(recordingLaunch, { confine: false }),
      { ...crossSiteHeaders, 'content-type': 'application/json' },
      JSON.stringify({ path: 'folder' }),
    )
    expect(response.status).toBe(403)
    expect((await response.json()).error).toContain('https://attacker.example')
    expect(launchedPaths).toEqual([])
  })

  test('opens for the explorer page itself, on its own origin', async () => {
    launchedPaths = []
    const response = await sendOpen(
      openApplication,
      {
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
      },
      JSON.stringify({ path: 'folder' }),
    )
    expect(response.status).toBe(200)
    expect(launchedPaths).toEqual([join(openRoot, 'folder')])
  })

  test('opens for an Origin listed in EXPLORER_ALLOWED_ORIGINS', async () => {
    launchedPaths = []
    const response = await sendOpen(
      createOpenApplication(recordingLaunch, { allowedOrigins: ['http://127.0.0.1:4600'] }),
      {
        host: 'localhost:3000',
        origin: 'http://127.0.0.1:4600',
        'sec-fetch-site': 'same-site',
        'content-type': 'application/json',
      },
      JSON.stringify({ path: 'folder' }),
    )
    expect(response.status).toBe(200)
    expect(launchedPaths).toEqual([join(openRoot, 'folder')])
  })

  test('a launcher that exits non-zero answers 500 with its status and stderr', async () => {
    const response = await requestOpen(
      createOpenApplication(async () => {
        throw new Error('xdg-open exited with status 3: no method available for opening')
      }),
      'folder',
    )
    expect(response.status).toBe(500)
    expect((await response.json()).error).toContain('exited with status 3')
  })

  test('a launcher that cannot be spawned answers 500 with its reason', async () => {
    const failingApplication = createOpenApplication(async () => {
      throw new Error('Executable not found in $PATH: "xdg-open"')
    })
    const response = await requestOpen(failingApplication, 'folder')
    expect(response.status).toBe(500)
    expect((await response.json()).error).toBe(
      'failed to open with the default application: folder ' +
        '(Executable not found in $PATH: "xdg-open")',
    )
  })
})
