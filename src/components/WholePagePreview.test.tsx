import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Elysia } from 'elysia'
import { Window } from 'happy-dom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { createFilesystemRoutes } from '../../server/routes/filesystem'
import { createPreviewRoutes } from '../../server/routes/preview'
import { createFilesystemService } from '../../server/services/filesystem'
import { createPreviewService } from '../../server/services/preview'
import type { Preview } from '../../shared/preview.schema'
import { fetchPreview } from '../lib/api'
import { PreviewPanel } from './PreviewPanel'
import { PAGE_MAX_BYTES } from './WholePagePreview'

// The whole slice: a file on disk, the real routes, the client's own fetches and
// the mounted panel. Only the network between them is replaced.

const ORIGIN = 'http://explorer.test'
const END_OF_PAGE = '<p id="end-of-page">end of page</p>'
const MEBIBYTE = 1024 * 1024

const testWindow = new Window({ settings: { disableIframePageLoading: true } })
const replacedGlobals: Record<string, unknown> = {
  window: testWindow,
  document: testWindow.document,
  DOMParser: testWindow.DOMParser,
  IS_REACT_ACT_ENVIRONMENT: true,
}
const originalGlobals = new Map<string, PropertyDescriptor | undefined>()

let servedRoot: string
let requestedRawPaths: string[] = []
let rawRequestSignals: AbortSignal[] = []
let holdRawResponses: Promise<void> | null = null
let mountedRoot: Root | null = null
let panelContainer: HTMLElement

beforeAll(async () => {
  servedRoot = await realpath(await mkdtemp(join(tmpdir(), 'bfe-whole-page-')))
  const filesystemService = createFilesystemService({ rootAbsolutePath: servedRoot })
  const application = new Elysia()
    .use(createFilesystemRoutes({ filesystemService }))
    .use(createPreviewRoutes({ previewService: createPreviewService({ filesystemService }) }))
  replacedGlobals.fetch = async (address: string, requestOptions?: RequestInit) => {
    const request = new Request(`${ORIGIN}${address}`, requestOptions)
    const requestUrl = new URL(request.url)
    if (requestUrl.pathname === '/api/fs/raw') {
      requestedRawPaths.push(requestUrl.searchParams.get('path')!)
      rawRequestSignals.push(requestOptions!.signal!)
      await holdRawResponses
    }
    return application.handle(request)
  }
  for (const [globalName, value] of Object.entries(replacedGlobals)) {
    originalGlobals.set(globalName, Object.getOwnPropertyDescriptor(globalThis, globalName))
    Object.defineProperty(globalThis, globalName, { value, configurable: true, writable: true })
  }
})

afterEach(async () => {
  await act(async () => mountedRoot?.unmount())
  mountedRoot = null
  requestedRawPaths = []
  rawRequestSignals = []
  holdRawResponses = null
})

afterAll(async () => {
  for (const [globalName, descriptor] of originalGlobals) {
    if (descriptor === undefined) Reflect.deleteProperty(globalThis, globalName)
    else Object.defineProperty(globalThis, globalName, descriptor)
  }
  await rm(servedRoot, { recursive: true, force: true })
})

async function readPreview(name: string): Promise<Preview> {
  return fetchPreview({
    baseUrl: '',
    relativePath: name,
    fullText: false,
    abortSignal: new AbortController().signal,
  })
}

async function showPanel(
  preview: Preview,
  options: { renderDocument?: boolean; targetPath?: string } = {},
) {
  const ignore = () => {}
  if (mountedRoot === null) {
    const { createRoot } = await import('react-dom/client')
    panelContainer = document.createElement('div')
    document.body.replaceChildren(panelContainer)
    mountedRoot = createRoot(panelContainer)
  }
  await act(async () =>
    mountedRoot!.render(
      <PreviewPanel
        scrollRef={{ current: null }}
        isFocused={false}
        targetPath={options.targetPath ?? preview.path}
        preview={preview}
        previewError={null}
        isLoading={false}
        width={600}
        wrapText
        onToggleWrap={ignore}
        renderDocument={options.renderDocument ?? true}
        onToggleRenderDocument={ignore}
        isFullTextRequested={false}
        onLoadFullText={ignore}
        onFocusChange={ignore}
        rootPath={servedRoot}
        onOpenTreePath={ignore}
      />,
    ),
  )
}

async function waitUntilRead() {
  while (panelContainer.textContent!.includes('reading…')) {
    await act(async () => Bun.sleep(1))
  }
}

// The document inside the two nested frames, as a browser would parse it.
function renderedPage(): Document {
  const wrapperSource = panelContainer.querySelector('iframe')!.getAttribute('srcdoc')!
  const parser = new DOMParser()
  const pageSource = parser
    .parseFromString(wrapperSource, 'text/html')
    .querySelector('iframe')!
    .getAttribute('srcdoc')!
  return parser.parseFromString(pageSource, 'text/html')
}

const PAGES_BEYOND_THE_WINDOW: [description: string, markup: string][] = [
  ['beyond 1 MiB', `<p>${'x'.repeat(2_000)}</p>\n`.repeat(700) + END_OF_PAGE],
  ['beyond 4 000 lines', '<!-- line -->\n'.repeat(4_500) + END_OF_PAGE],
  [
    'with one line longer than 1 MiB',
    `<h1>first line</h1>\n<img src="data:image/png;base64,${'A'.repeat(2 * MEBIBYTE)}">\n${END_OF_PAGE}`,
  ],
  [
    'beyond the 8 MiB full-read budget',
    `<h1>first line</h1>\n<img src="data:image/png;base64,${'A'.repeat(9 * MEBIBYTE)}">\n${END_OF_PAGE}`,
  ],
]

describe('an HTML file larger than the preview window, rendered', () => {
  test.each(PAGES_BEYOND_THE_WINDOW)('%s is shown whole', async (_description, markup) => {
    await writeFile(join(servedRoot, 'page.html'), markup)
    const preview = await readPreview('page.html')
    // Otherwise the file would not test anything.
    expect(preview.isTruncated).toBe(true)

    await showPanel(preview)
    await waitUntilRead()

    expect(renderedPage().querySelector('#end-of-page')!.textContent).toBe('end of page')
    expect(panelContainer.querySelector('[role="status"]')).toBeNull()
    expect(panelContainer.textContent).not.toContain('Truncated')
    expect(panelContainer.textContent).not.toContain('load whole file')
  })

  test('is isolated like a small page', async () => {
    await writeFile(
      join(servedRoot, 'page.html'),
      `${'<!-- line -->\n'.repeat(4_500)}<script>run()</script><a href="/api/fs/list">link</a>`,
    )
    await showPanel(await readPreview('page.html'))
    await waitUntilRead()

    const frame = panelContainer.querySelector('iframe')!
    expect(frame.getAttribute('sandbox')).toBe('')
    expect(frame.hasAttribute('src')).toBe(false)
    expect(frame.getAttribute('srcdoc')).toContain("default-src 'none'")
    expect(renderedPage().querySelector('script, [href]')).toBeNull()
    expect(renderedPage().querySelector('a')!.textContent).toBe('link')
  })

  test('shows its source from the window, with the banner, when the switch is off', async () => {
    await writeFile(join(servedRoot, 'page.html'), '<p>line</p>\n'.repeat(4_500))
    const preview = await readPreview('page.html')
    // Four lines are enough to show the source renderer is mounted.
    await showPanel({ ...preview, lines: preview.lines.slice(0, 4) }, { renderDocument: false })

    expect(panelContainer.querySelector('[role="status"]')!.textContent).toContain('Truncated')
    expect(panelContainer.querySelector('iframe')).toBeNull()
    expect(requestedRawPaths).toEqual([])
  })

  test('is discarded when the selection moves while it is being read', async () => {
    await writeFile(join(servedRoot, 'page.html'), '<!-- line -->\n'.repeat(4_500))
    const preview = await readPreview('page.html')
    const { promise, resolve: releaseRawResponses } = Promise.withResolvers<void>()
    holdRawResponses = promise

    await showPanel(preview)
    expect(panelContainer.textContent).toContain('reading…')
    expect(rawRequestSignals[0]!.aborted).toBe(false)

    // The next entry is selected and its preview has not arrived yet.
    await showPanel(preview, { targetPath: 'next.txt' })
    expect(rawRequestSignals[0]!.aborted).toBe(true)
    releaseRawResponses()
    await act(async () => Bun.sleep(20))
    expect(panelContainer.querySelector('iframe')).toBeNull()
    expect(requestedRawPaths).toEqual(['page.html'])
  })

  test('states the reason when the file is gone by the time it is read', async () => {
    await writeFile(join(servedRoot, 'gone.html'), '<!-- line -->\n'.repeat(4_500))
    const preview = await readPreview('gone.html')
    await rm(join(servedRoot, 'gone.html'))
    await showPanel(preview)
    await waitUntilRead()

    expect(panelContainer.querySelector('iframe')).toBeNull()
    expect(panelContainer.textContent).toContain('gone.html')
  })

  test('above the size limit is neither read nor cut, and the panel says why', async () => {
    await writeFile(join(servedRoot, 'page.html'), '<!-- line -->\n'.repeat(4_500))
    const preview = await readPreview('page.html')
    await showPanel({ ...preview, sizeBytes: PAGE_MAX_BYTES + 1 })

    expect(requestedRawPaths).toEqual([])
    expect(panelContainer.querySelector('iframe')).toBeNull()
    expect(panelContainer.textContent).toContain('larger than 32M is not rendered')
  })
})

test('a page that fits the preview window takes no second request', async () => {
  await writeFile(join(servedRoot, 'small.html'), END_OF_PAGE)
  await showPanel(await readPreview('small.html'))
  expect(renderedPage().querySelector('#end-of-page')).not.toBeNull()
  expect(requestedRawPaths).toEqual([])
})
