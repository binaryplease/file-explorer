import { useEffect, useState, type RefObject } from 'react'
import type { Preview } from '../../shared/preview.schema'
import { useApiBase } from '../lib/apiBase'
import { fetchPageSource } from '../lib/api'
import { formatBytes } from '../lib/format'
import { RenderedPagePreview } from './RenderedPagePreview'

// The largest file rendered as a page. A page is rendered whole or not at all,
// so above this the panel states the reason. The limit exists because the page
// is parsed on the main thread: isolating 32 MiB of dense table markup held it
// for 4.4 s in Chromium 158, and a 5.8 MB page that is mostly one embedded image
// for 0.06 s (docs/decisions/2026-12-18-a-rendered-page-is-read-whole.md).
export const PAGE_MAX_BYTES = 32 * 1024 * 1024

type PageRead =
  | { state: 'reading' }
  | { state: 'read'; source: string }
  | { state: 'failed'; message: string }

// An HTML file that continues past the preview window. The window would cut the
// page, so the whole file is read from the raw endpoint, which streams it
// without buffering it in the server. The read starts after the preview has
// arrived and is aborted when the selection moves. Mount it with a `key` per
// path.
export function WholePagePreview({
  preview,
  isSelected,
  panelRef,
  onFocusChange,
}: {
  preview: Preview
  // False once the tree's selection has moved to another entry. The panel keeps
  // showing this file until the next preview arrives, and a page still being
  // read must not be parsed in that time.
  isSelected: boolean
  panelRef: RefObject<HTMLDivElement | null>
  onFocusChange: (isFocused: boolean) => void
}) {
  const apiBase = useApiBase()
  const [pageRead, setPageRead] = useState<PageRead>({ state: 'reading' })
  const isTooLarge = (preview.sizeBytes ?? 0) > PAGE_MAX_BYTES

  useEffect(() => {
    if (!isSelected || isTooLarge) return
    const abortController = new AbortController()
    setPageRead({ state: 'reading' })
    fetchPageSource({
      baseUrl: apiBase,
      relativePath: preview.path,
      abortSignal: abortController.signal,
    })
      .then((source) => {
        if (!abortController.signal.aborted) setPageRead({ state: 'read', source })
      })
      .catch((pageReadError: unknown) => {
        if (abortController.signal.aborted) return
        setPageRead({
          state: 'failed',
          message: pageReadError instanceof Error ? pageReadError.message : String(pageReadError),
        })
      })
    return () => abortController.abort()
  }, [apiBase, preview.path, isSelected, isTooLarge])

  if (isTooLarge) {
    return (
      <div className="px-4 py-3 text-xs text-dim">
        A page larger than {formatBytes(PAGE_MAX_BYTES)} is not rendered in the panel. Turn off
        “rendered” to read its source, or open the file.
      </div>
    )
  }
  if (pageRead.state === 'reading') {
    return <div className="px-4 py-3 text-xs text-faint">reading…</div>
  }
  if (pageRead.state === 'failed') {
    return <div className="px-4 py-3 text-xs text-bar-a">{pageRead.message}</div>
  }
  return (
    <RenderedPagePreview
      source={pageRead.source}
      name={preview.name}
      panelRef={panelRef}
      onFocusChange={onFocusChange}
    />
  )
}
