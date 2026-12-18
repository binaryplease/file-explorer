import { useEffect, useMemo, useRef, type RefObject } from 'react'
import { isolatedPageFrameSource } from '../lib/isolatedPage'

// An HTML file shown as the page it is, cut off from the explorer and from the
// network. `src/lib/isolatedPage.ts` states the threat and what each layer
// closes; the `sandbox=""` here is one of them. It must stay empty:
// `allow-same-origin` would give a previewed file the explorer's origin, and
// with it the read API.
//
// Mount it with a `key` that changes with the source. Assigning a new `srcdoc`
// to a live frame adds an entry to the browser's history, which is the
// explorer's back button.
export function RenderedPagePreview({
  source,
  name,
  panelRef,
  onFocusChange,
}: {
  source: string
  name: string
  // The panel's focusable scroll container, which this frame sits in.
  panelRef: RefObject<HTMLDivElement | null>
  onFocusChange: (isFocused: boolean) => void
}) {
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const frameSource = useMemo(() => isolatedPageFrameSource(source), [source])

  // A click inside the page gives it the keyboard without any focus event on the
  // panel: the explorer's window reports `blur` with the frame as its active
  // element, and `focus` once the keyboard is back. Firefox updates the active
  // element only after `blur` has fired, so it is read one task later.
  useEffect(() => {
    let pageHoldsKeyboard = false
    let activeElementCheck: number | undefined
    const handleWindowBlur = () => {
      window.clearTimeout(activeElementCheck)
      activeElementCheck = window.setTimeout(() => {
        if (frameRef.current === null || document.activeElement !== frameRef.current) return
        pageHoldsKeyboard = true
        onFocusChange(true)
      })
    }
    const handleWindowFocus = () => {
      if (!pageHoldsKeyboard || document.activeElement === frameRef.current) return
      pageHoldsKeyboard = false
      onFocusChange(panelRef.current?.contains(document.activeElement) ?? false)
    }
    window.addEventListener('blur', handleWindowBlur)
    window.addEventListener('focus', handleWindowFocus)
    return () => {
      window.clearTimeout(activeElementCheck)
      window.removeEventListener('blur', handleWindowBlur)
      window.removeEventListener('focus', handleWindowFocus)
      if (pageHoldsKeyboard) onFocusChange(false)
    }
  }, [onFocusChange, panelRef])

  if (frameSource === null) {
    return (
      <div className="px-4 py-3 text-xs text-bar-a">
        This page could not be isolated, so it is not rendered. Turn off “rendered” to read its
        source.
      </div>
    )
  }

  return (
    <iframe
      ref={frameRef}
      sandbox=""
      srcDoc={frameSource}
      title={`Rendered page of ${name}`}
      className="min-h-0 w-full flex-1 border-0 bg-white"
    />
  )
}
