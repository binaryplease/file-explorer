// Turns the source of an HTML file into the `srcdoc` of a frame that shows the
// page and can do nothing else (docs/requirements/017-rendered-html-preview.md).
// Pure: markup in, markup out. `RenderedPagePreview` mounts the result.
//
// The threat is the one the raw endpoint's headers state: a previewed file is
// untrusted, and the explorer's origin carries an unauthenticated read API for
// the whole filesystem. Each layer below closes one route:
//
//   - `sandbox=""` on both frames: no script, no form submission, no popup, no
//     navigation of the explorer's page, no meta refresh, and an opaque origin,
//     so the page has no access to the explorer's DOM, storage or cookies.
//   - `PAGE_CONTENT_POLICY` in the page frame: no subresource leaves the machine
//     or reaches `/api`. Only inline styles and `data:` media load.
//   - The same policy in the frame *around* the page frame. A sandboxed frame
//     may still navigate itself, and the policy consulted for that navigation is
//     the embedding document's (`frame-src`, here through `default-src 'none'`).
//     The wrapper exists to be that document, because the explorer's own page
//     cannot carry the rule: a host application may own it, and the PDF preview
//     needs a frame that loads.
//   - `removeNetworkReach`: link and form targets are taken out of the markup,
//     so a click does nothing. With the policies alone a blocked link would
//     replace the page with the browser's error page. It also removes
//     `<link rel="preconnect">` and `dns-prefetch`, which no policy covers.

export const PAGE_CONTENT_POLICY = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  'font-src data:',
  'media-src data:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

const POLICY_META = `<meta http-equiv="Content-Security-Policy" content="${PAGE_CONTENT_POLICY}">`

// An anchor without `href` loses the browser's link appearance. This restores it
// at zero specificity and ahead of the page's own styles, so any rule the page
// has for its links wins.
const INERT_LINK_ATTRIBUTE = 'data-inert-link'
const INERT_LINK_STYLE =
  `<style>:where([${INERT_LINK_ATTRIBUTE}])` +
  '{color:LinkText;text-decoration:underline;cursor:not-allowed}</style>'

// What stands ahead of every byte of the page, so the policy is in force before
// the page's first element is parsed. The doctype also sets the parsing mode: a
// `<table>` closes an open `<p>` only outside quirks mode. The page's own
// doctype and `<head>` tag are ignored after this one, and the attributes of its
// `<html>` tag are merged into this one.
const PAGE_FRAME_PREFIX = `<!doctype html><html><head>${POLICY_META}${INERT_LINK_STYLE}`

// White is the canvas a browser gives a page that sets no background. The page
// is not re-themed, so this is deliberately not a theme token.
const WRAPPER_STYLE =
  '<style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}' +
  'iframe{display:block;border:0;width:100%;height:100%}</style>'

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'

// `meta[http-equiv]` covers refresh, the page's own policy and
// `x-dns-prefetch-control`; `script` covers speculation rules.
const REMOVED_ELEMENTS_SELECTOR = 'script, base, link, meta[http-equiv]'

const REMOVED_ATTRIBUTES = ['ping', 'action', 'formaction', 'target', 'formtarget', 'autofocus']

const EMBED_SOURCE_ATTRIBUTES: Record<string, string[]> = {
  iframe: ['src', 'srcdoc'],
  frame: ['src'],
  embed: ['src'],
  object: ['data'],
}

const LINK_ATTRIBUTES = ['href', 'xlink:href']

// SVG uses `href` for references inside the file (`<use href="#icon">`, a
// gradient's base) and for embedded images. Those stay, except on an SVG `<a>`.
function isInternalReference(element: Element, attributeValue: string): boolean {
  return (
    element.namespaceURI === SVG_NAMESPACE &&
    element.localName !== 'a' &&
    /^\s*(#|data:)/i.test(attributeValue)
  )
}

// SVG animation can write an `href` without any script.
function animatesLinkTarget(element: Element): boolean {
  return LINK_ATTRIBUTES.includes(
    (element.getAttribute('attributeName') ?? '').trim().toLowerCase(),
  )
}

// Removes everything by which the parsed page could navigate or connect, and
// reports whether there was anything to remove.
function removeNetworkReach(parsedRoot: Document | DocumentFragment): boolean {
  let removedAnything = false

  for (const element of Array.from(parsedRoot.querySelectorAll('*'))) {
    if (element.matches(REMOVED_ELEMENTS_SELECTOR) || animatesLinkTarget(element)) {
      element.remove()
      removedAnything = true
      continue
    }

    const elementName = element.localName.toLowerCase()
    for (const attributeName of [
      ...REMOVED_ATTRIBUTES,
      ...(EMBED_SOURCE_ATTRIBUTES[elementName] ?? []),
    ]) {
      if (!element.hasAttribute(attributeName)) continue
      element.removeAttribute(attributeName)
      removedAnything = true
    }

    for (const attributeName of LINK_ATTRIBUTES) {
      const attributeValue = element.getAttribute(attributeName)
      if (attributeValue === null || isInternalReference(element, attributeValue)) continue
      element.removeAttribute(attributeName)
      if (element.namespaceURI !== SVG_NAMESPACE) element.setAttribute(INERT_LINK_ATTRIBUTE, '')
      removedAnything = true
    }

    // Template content is a separate fragment that `querySelectorAll` does not
    // enter, and `<template shadowrootmode>` becomes visible when the frame
    // parses it.
    if (elementName === 'template') {
      const templateContent = (element as HTMLTemplateElement).content
      if (templateContent && removeNetworkReach(templateContent)) removedAnything = true
    }
  }

  return removedAnything
}

// Writing a parsed page out and parsing it again can yield a different tree, and
// markup can be crafted so that a link appears only the second time. So the
// result is accepted only once a parse of it finds nothing left to remove. Each
// pass parses the exact string the frame will parse, prefix included: checking
// the page without its prefix would check a different tree.
//
// A NUL is replaced before the first pass for the same reason. `DOMParser` drops
// one in body text, but the frame reads the page out of the wrapper's `srcdoc`
// attribute, where the parser turns it into U+FFFD. By the HTML standard that
// counts as text and makes the frame ignore a later `<frameset>`, which in the
// check had deleted the body and the links in it. Chromium 158 does not count
// U+FFFD there, so it applies the `<frameset>` in both.
const MAXIMUM_PARSE_PASSES = 5

function inertPageFrameSource(
  pageSource: string,
  parseHtml: (markup: string) => Document,
): string | null {
  let pageMarkup = pageSource.replaceAll('\0', '\uFFFD')
  for (let passNumber = 1; passNumber <= MAXIMUM_PARSE_PASSES; passNumber++) {
    const pageFrameSource = PAGE_FRAME_PREFIX + pageMarkup
    const parsedPage = parseHtml(pageFrameSource)
    // The prefix's own two elements, always the first in the head.
    parsedPage.head.firstElementChild?.remove()
    parsedPage.head.firstElementChild?.remove()
    if (!removeNetworkReach(parsedPage)) return pageFrameSource
    pageMarkup = parsedPage.documentElement.outerHTML
  }
  return null
}

function escapeAttributeValue(attributeValue: string): string {
  return attributeValue.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
}

// `DOMParser` documents are inert: nothing in them runs or loads.
function parseWithBrowser(markup: string): Document {
  return new DOMParser().parseFromString(markup, 'text/html')
}

// The `srcdoc` for the outer frame, or null when the page could not be made
// inert. The caller must mount it with `sandbox=""`.
export function isolatedPageFrameSource(
  pageSource: string,
  parseHtml: (markup: string) => Document = parseWithBrowser,
): string | null {
  const pageFrameSource = inertPageFrameSource(pageSource, parseHtml)
  if (pageFrameSource === null) return null
  return (
    `<!doctype html>${POLICY_META}${WRAPPER_STYLE}` +
    `<iframe sandbox="" title="Page" srcdoc="${escapeAttributeValue(pageFrameSource)}"></iframe>`
  )
}
