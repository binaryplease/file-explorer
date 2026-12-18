import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { renderToString } from 'react-dom/server'
import { PreviewSchema, type Preview } from '../../shared/preview.schema'
import { PreviewPanel } from './PreviewPanel'

const testWindow = new Window()
const originalDomParser = globalThis.DOMParser

// Only the parser the isolation step calls in a browser; the panel itself is
// rendered to a string.
beforeAll(() => {
  globalThis.DOMParser = testWindow.DOMParser as unknown as typeof DOMParser
})
afterAll(() => {
  globalThis.DOMParser = originalDomParser
})

function textPreview(name: string, language: string, lineText: string): Preview {
  return PreviewSchema.parse({
    path: name,
    name,
    kind: 'text',
    language,
    sizeBytes: lineText.length,
    bytesShown: lineText.length,
    lines: [{ number: 1, text: lineText }],
  })
}

function renderPanel(options: {
  preview: Preview | null
  renderDocument?: boolean
  previewError?: string | null
}) {
  const ignore = () => {}
  const markup = renderToString(
    <PreviewPanel
      scrollRef={{ current: null }}
      isFocused={false}
      targetPath="page.html"
      preview={options.preview}
      previewError={options.previewError ?? null}
      isLoading={false}
      width={600}
      wrapText
      onToggleWrap={ignore}
      renderDocument={options.renderDocument ?? true}
      onToggleRenderDocument={ignore}
      isFullTextRequested={false}
      onLoadFullText={ignore}
      onFocusChange={ignore}
      rootPath="/root"
      onOpenTreePath={ignore}
    />,
  )
  const panelDocument = new testWindow.DOMParser().parseFromString(markup, 'text/html')
  const findToggle = (label: string) =>
    Array.from(panelDocument.querySelectorAll('button[aria-pressed]')).find(
      (button) => button.textContent === label,
    )
  return { panelDocument, findToggle }
}

describe('an HTML file in the preview panel', () => {
  const htmlPreview = textPreview('page.html', 'html', '<h1>Hello</h1><script>run()</script>')

  test('renders in a frame with an empty sandbox and no address of its own', () => {
    const { panelDocument, findToggle } = renderPanel({ preview: htmlPreview })
    const frames = panelDocument.querySelectorAll('iframe')

    expect(frames).toHaveLength(1)
    // Any token here (`allow-same-origin`, `allow-scripts`, …) opens the
    // explorer or the network to the page.
    expect(frames[0]!.getAttribute('sandbox')).toBe('')
    expect(frames[0]!.hasAttribute('src')).toBe(false)
    expect(frames[0]!.getAttribute('srcdoc')).toContain("default-src 'none'")
    expect(frames[0]!.getAttribute('srcdoc')).toContain('Hello')
    expect(frames[0]!.getAttribute('srcdoc')).not.toContain('run()')
    // The page's markup never becomes part of the explorer's own document.
    expect(panelDocument.querySelector('h1')).toBeNull()
    expect(findToggle('rendered')!.getAttribute('aria-pressed')).toBe('true')
  })

  test('shows its source when the shared switch is off', () => {
    const { panelDocument, findToggle } = renderPanel({
      preview: htmlPreview,
      renderDocument: false,
    })
    expect(panelDocument.querySelector('iframe')).toBeNull()
    expect(panelDocument.body.textContent).toContain('<h1>Hello</h1><script>run()</script>')
    expect(findToggle('rendered')!.getAttribute('aria-pressed')).toBe('false')
    expect(findToggle('wrap')).toBeDefined()
  })

  test('announces a short read in the source view only', () => {
    const truncatedPreview: Preview = {
      ...htmlPreview,
      sizeBytes: 5_000,
      isTruncated: true,
      truncationReason: 'line-budget',
    }
    const sourceView = renderPanel({ preview: truncatedPreview, renderDocument: false })
    const sourceNotice = sourceView.panelDocument.querySelector('[role="status"]')!.textContent
    expect(sourceNotice).toContain('Truncated')
    expect(sourceNotice).toContain('load whole file')

    // The rendered view waits for the whole file instead of showing a part.
    const { panelDocument } = renderPanel({ preview: truncatedPreview })
    expect(panelDocument.querySelector('[role="status"]')).toBeNull()
    expect(panelDocument.querySelector('iframe')).toBeNull()
    expect(panelDocument.body.textContent).toContain('reading…')
  })

  test('shows the reason instead of a frame when the read failed', () => {
    const { panelDocument } = renderPanel({ preview: null, previewError: 'not found: page.html' })
    expect(panelDocument.querySelector('iframe')).toBeNull()
    expect(panelDocument.body.textContent).toContain('not found: page.html')
  })
})

describe('the other text kinds', () => {
  test('markdown uses the same switch and no frame', () => {
    const { panelDocument, findToggle } = renderPanel({
      preview: textPreview('notes.md', 'markdown', '# Hello'),
    })
    expect(panelDocument.querySelector('iframe')).toBeNull()
    expect(panelDocument.querySelector('h1')!.textContent).toBe('Hello')
    expect(findToggle('rendered')!.getAttribute('aria-pressed')).toBe('true')
  })

  test('HTML inside markdown stays escaped', () => {
    const { panelDocument } = renderPanel({
      preview: textPreview('notes.md', 'markdown', 'before <u id="embedded">x</u>'),
    })
    expect(panelDocument.querySelector('#embedded')).toBeNull()
  })

  test('a file without a rendered view has no switch', () => {
    const { findToggle } = renderPanel({ preview: textPreview('data.json', 'json', '{}') })
    expect(findToggle('rendered')).toBeUndefined()
  })
})
