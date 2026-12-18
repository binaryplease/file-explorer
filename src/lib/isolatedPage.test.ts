import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { isolatedPageFrameSource, PAGE_CONTENT_POLICY } from './isolatedPage'

const testWindow = new Window()

function parseHtml(markup: string): Document {
  return new testWindow.DOMParser().parseFromString(markup, 'text/html') as unknown as Document
}

// The two documents the browser ends up with: the wrapper and, inside it, the
// page.
function renderFrames(pageSource: string) {
  const wrapperSource = isolatedPageFrameSource(pageSource, parseHtml)
  if (wrapperSource === null) throw new Error('the page was refused')
  const wrapperDocument = parseHtml(wrapperSource)
  const pageFrame = wrapperDocument.querySelector('iframe')!
  const pageFrameSource = pageFrame.getAttribute('srcdoc')!
  return {
    wrapperSource,
    wrapperDocument,
    pageFrame,
    pageFrameSource,
    pageDocument: parseHtml(pageFrameSource),
  }
}

describe('the policy that cuts the page off', () => {
  test('allows inline styles and data: media, and nothing that can be fetched', () => {
    expect(PAGE_CONTENT_POLICY.split('; ').sort()).toEqual([
      "base-uri 'none'",
      "default-src 'none'",
      'font-src data:',
      "form-action 'none'",
      'img-src data:',
      'media-src data:',
      "style-src 'unsafe-inline'",
    ])
  })

  test('opens both the wrapper and the page, ahead of any page markup', () => {
    const policyMeta =
      `<meta http-equiv="Content-Security-Policy" content="${PAGE_CONTENT_POLICY}">`
    const { wrapperSource, pageFrameSource } = renderFrames('<html><head></head><p>text</p></html>')

    expect(wrapperSource).toStartWith(`<!doctype html>${policyMeta}`)
    expect(pageFrameSource).toStartWith(`<!doctype html><html><head>${policyMeta}`)
  })

  test('puts the page in a frame with an empty sandbox', () => {
    expect(renderFrames('<p>text</p>').pageFrame.getAttribute('sandbox')).toBe('')
  })
})

describe('the page inside the frame', () => {
  test('arrives verbatim when there is nothing to remove', () => {
    const pageSource = '<style>p{color:red}</style><p title="a &amp; b">1 &lt; 2 “q” </p>'
    expect(renderFrames(pageSource).pageFrameSource).toEndWith(pageSource)
  })

  test('cannot break out of the srcdoc attribute', () => {
    const { wrapperDocument, pageDocument } = renderFrames(
      `<p>"></iframe><b id="escaped">&quot;></iframe></b></p>`,
    )
    expect(wrapperDocument.querySelector('#escaped')).toBeNull()
    expect(wrapperDocument.querySelectorAll('iframe')).toHaveLength(1)
    expect(pageDocument.querySelector('#escaped')).not.toBeNull()
  })

  test('keeps link and form markup but none of their targets', () => {
    const { pageDocument } = renderFrames(
      `<a href="https://example.com/" target="_self" ping="/ping">link</a>
       <map><area href="/area"></map>
       <form action="/submit" target="_top"><button formaction="/other">send</button></form>`,
    )
    expect(pageDocument.querySelector('a')!.textContent).toBe('link')
    expect(pageDocument.querySelector('a')!.hasAttribute('data-inert-link')).toBe(true)
    expect(pageDocument.querySelector('button')!.textContent).toBe('send')
    expect(
      pageDocument.querySelector(
        '[href], [target], [ping], [action], [formaction]',
      ),
    ).toBeNull()
  })

  test('loses scripts, resource hints, refreshes and base URLs', () => {
    const { pageFrameSource, pageDocument } = renderFrames(
      `<base href="https://example.com/"><link rel="preconnect" href="https://example.com">
       <meta http-equiv="refresh" content="0;url=https://example.com/">
       <script>fetch('/api/fs/list')</script><p>kept</p>`,
    )
    expect(pageFrameSource).not.toContain('example.com')
    expect(pageDocument.querySelector('script, base, link')).toBeNull()
    expect(pageFrameSource).not.toContain('fetch(')
    expect(pageFrameSource).toContain('<p>kept</p>')
  })

  test('loses the sources of nested frames and plug-ins', () => {
    const { pageDocument } = renderFrames(
      `<iframe src="/a" srcdoc="<a href=/b target=_self>b</a>"></iframe>
       <object data="/c"></object><embed src="/d">`,
    )
    expect(pageDocument.querySelector('[src], [srcdoc], [data]')).toBeNull()
  })

  test('loses SVG links, including one that an animation would write', () => {
    const { pageDocument } = renderFrames(
      `<svg><a xlink:href="/a"><animate attributeName="href" to="/b"/><text>t</text></a>
       <a href="#c"><set attributeName="xlink:href" to="/d"/></a></svg>`,
    )
    for (const anchor of Array.from(pageDocument.querySelectorAll('a'))) {
      expect(anchor.hasAttribute('href')).toBe(false)
      expect(anchor.hasAttribute('xlink:href')).toBe(false)
    }
    expect(pageDocument.querySelector('animate, set')).toBeNull()
  })

  test('keeps SVG references inside the file and drops those that leave it', () => {
    const { pageDocument } = renderFrames(
      `<svg><use id="inside" href="#icon"/><use id="outside" href="/icons.svg#icon"/></svg>
       <a href="/link">link</a>`,
    )
    expect(pageDocument.querySelector('#inside')!.getAttribute('href')).toBe('#icon')
    expect(pageDocument.querySelector('#outside')!.hasAttribute('href')).toBe(false)
  })

  test('loses link targets inside templates, at any depth', () => {
    const { pageFrameSource } = renderFrames(
      `<div><template shadowrootmode="open"><a href="/outer">a</a>
       <template><a href="/inner">b</a></template></template></div>`,
    )
    expect(pageFrameSource).not.toContain('href')
  })
})

describe('markup that changes when it is parsed again', () => {
  test('is checked again until a parse finds nothing to remove', () => {
    // Stands in for a browser whose second parse reveals a link: the first parse
    // sees only a script to remove.
    const parsedMarkups: string[] = []
    const frameSource = isolatedPageFrameSource('<script></script>', (markup) => {
      parsedMarkups.push(markup)
      return parseHtml(
        parsedMarkups.length === 2 ? '<a href="/revealed" target="_self">x</a>' : markup,
      )
    })
    expect(parsedMarkups).toHaveLength(3)
    expect(frameSource).toContain('>x</a>')
    expect(frameSource).not.toContain('/revealed')
  })

  // The check is only worth something for the tree it looked at. Without the
  // doctype, `DOMParser` uses quirks mode and the frame does not, and the first
  // page here keeps a live preconnect and a live link in a browser.
  test.each([
    '<math><mtext><p><table></table><mglyph><style><p>' +
      '<link rel="preconnect" href="https://host.example">' +
      '<a href="https://host.example/">click</a></p></style>',
    '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2 Final//EN"><a href="/link">x</a>',
    '<!doctype html><a href="/link">x</a>',
    '<p>nothing to remove</p>',
  ])('is checked as the exact document the frame parses: %s', (pageSource) => {
    const parsedMarkups: string[] = []
    const wrapperSource = isolatedPageFrameSource(pageSource, (markup) => {
      parsedMarkups.push(markup)
      return parseHtml(markup)
    })!
    for (const parsedMarkup of parsedMarkups) {
      expect(parsedMarkup).toStartWith('<!doctype html><html><head><meta http-equiv=')
    }
    expect(parsedMarkups.at(-1)).toBe(
      parseHtml(wrapperSource).querySelector('iframe')!.getAttribute('srcdoc')!,
    )
  })

  // In a parser that follows the HTML standard, a NUL here made the check see a
  // page without a body while the frame kept the preconnect and the link.
  // happy-dom does not reproduce that, so the strings are compared: no parse may
  // see a NUL.
  test('is checked with every NUL already replaced as the frame would replace it', () => {
    const parsedMarkups: string[] = []
    const wrapperSource = isolatedPageFrameSource(
      '<div><link rel="preconnect" href="https://host.example">' +
        '<a href="https://host.example/"></a>\0</div>\0<frameset></frameset>',
      (markup) => {
        parsedMarkups.push(markup)
        return parseHtml(markup)
      },
    )!
    expect(parsedMarkups[0]).toContain('</a>\uFFFD</div>\uFFFD<frameset>')
    for (const parsedMarkup of parsedMarkups) expect(parsedMarkup).not.toContain('\0')
    expect(wrapperSource).not.toContain('\0')
    expect(wrapperSource).not.toContain('host.example')
  })

  test('is refused when it never settles', () => {
    expect(isolatedPageFrameSource('<p>', () => parseHtml('<a href="/again">x</a>'))).toBeNull()
  })
})
