// @vitest-environment jsdom
import { describe, it, expect, beforeAll } from 'vitest'
// @ts-ignore — vendored JS module, no type declarations
import { routeType, inertType, isCssStylesheetPI, sandboxContent, EPUB } from './epub.js'

// TSUZURI PATCH (13): every document-capable manifest type must reach the sanitised path.
describe('content type routing', () => {
  it('normalises parameters and case', () => {
    expect(routeType('application/xhtml+xml; charset=utf-8')).toBe('application/xhtml+xml')
    expect(routeType('Text/HTML;charset=utf-8')).toBe('text/html')
    expect(routeType(' image/SVG+xml ')).toBe('image/svg+xml')
    expect(routeType('text/css;charset=utf-8')).toBe('text/css')
  })
  it('parses any other XML as XHTML', () => {
    for (const t of ['application/xml', 'text/xml', 'application/rss+xml', 'application/xslt+xml'])
      expect(routeType(t)).toBe('application/xhtml+xml')
  })
  it('leaves non-document types alone', () => {
    expect(routeType('image/png')).toBe('image/png')
    expect(routeType('font/otf')).toBe('font/otf')
  })
  it('makes an unsanitised blob that could render as a document inert', () => {
    for (const t of ['application/xhtml+xml', 'text/html', 'image/svg+xml', 'text/xsl', '', undefined])
      expect(inertType(t)).toBe('text/plain')
    expect(inertType('image/jpeg')).toBe('image/jpeg')
    expect(inertType('font/woff2')).toBe('font/woff2')
  })
})

const XHTML_NS = 'http://www.w3.org/1999/xhtml'
const XHTML = 'application/xhtml+xml'
const SVG = 'image/svg+xml'
const parse = (str: string, type: string) => new DOMParser().parseFromString(str, type as DOMParserSupportedType)
const serialize = (doc: Document) => new XMLSerializer().serializeToString(doc)
const page = (body: string, head = '<title>t</title>') =>
  `<html xmlns="${XHTML_NS}"><head>${head}</head><body>${body}</body></html>`
const hasHandler = (doc: Document) =>
  [...doc.querySelectorAll('*')].some((el) => [...el.attributes].some((a) => /^on/i.test(a.name)))
const cspMeta = (doc: Document) => {
  const head = doc.documentElement.firstElementChild!
  const meta = head.firstElementChild!
  return head.localName === 'head' && meta.namespaceURI === XHTML_NS && meta.localName === 'meta'
    && meta.getAttribute('http-equiv') === 'Content-Security-Policy' ? meta : null
}

describe('xml-stylesheet instructions', () => {
  it('keeps only an explicit text/css type', () => {
    expect(isCssStylesheetPI('type="text/css" href="a.css"')).toBe(true)
    expect(isCssStylesheetPI("href='a.css' type='text/css'")).toBe(true)
    for (const data of ['type="text/xsl" href="a.xsl"', 'type="text/xml" href="a.xsl"',
      'type="application/xml" href="a.xsl"', 'href="a.xsl"', 'type="text/css" type="text/xsl" href="a"', ''])
      expect(isCssStylesheetPI(data)).toBe(false)
  })
  it('sandboxContent removes every non-CSS stylesheet instruction', () => {
    const pis = ['text/xml', 'application/xml', 'text/xsl', null, 'text/css']
      .map((t) => `<?xml-stylesheet ${t ? `type="${t}" ` : ''}href="x"?>`).join('')
    const doc = parse(`<?xml version="1.0"?>${pis}${page('<p>a</p>')}`, XHTML)
    sandboxContent(doc, XHTML)
    const left = [...doc.childNodes].filter((n) => n.nodeType === 7) as ProcessingInstruction[]
    expect(left.map((n) => n.data)).toEqual(['type="text/css" href="x"'])
  })
})

describe('sandboxContent', () => {
  it('puts the XHTML CSP meta first in <head>', () => {
    const doc = parse(page('<p>a</p>', '<link rel="stylesheet" href="a.css"/>'), XHTML)
    expect(sandboxContent(doc, XHTML)).toBe(doc)
    expect(cspMeta(doc)?.getAttribute('content')).toContain("script-src 'none'")
  })
  it('adds a <head> when there is none, and strips scripts', () => {
    const doc = parse(`<html xmlns="${XHTML_NS}"><script>x()</script><body><p>a</p></body></html>`, XHTML)
    sandboxContent(doc, XHTML)
    expect(cspMeta(doc)).not.toBeNull()
    expect(doc.querySelector('script')).toBeNull()
  })
  it('removes <meta http-equiv=refresh>', () => {
    const doc = parse(page('<p>a</p>', '<meta http-equiv="Refresh" content="0;url=https://e.invalid/"/>'), XHTML)
    sandboxContent(doc, XHTML)
    expect([...doc.querySelectorAll('meta')].map((m) => m.getAttribute('http-equiv'))).toEqual(['Content-Security-Policy'])
  })
  it('serves an XHTML/XML document whose root is not XHTML <html> inert', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" onload="x()"><rect onclick="x()"/></svg>'
    expect(sandboxContent(parse(svg, XHTML), XHTML)).toBeNull()
    expect(sandboxContent(parse(svg, 'application/xml'), XHTML)).toBeNull()
    const foreign = `<r xmlns="urn:x" xmlns:h="${XHTML_NS}"><h:img src="x" onerror="x()"/></r>`
    expect(sandboxContent(parse(foreign, XHTML), XHTML)).toBeNull()
  })
  it('wraps a spine SVG in a CSP’d XHTML page', () => {
    const svg = parse('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">'
      + '<a xlink:href="java&#9;script:x()"><text>t</text></a>'
      + '<animate attributeName="href" values="x;javascript:y()"/></svg>', SVG)
    const out = sandboxContent(svg, SVG, true)
    expect(out.documentElement.localName).toBe('html')
    expect(cspMeta(out)).not.toBeNull()
    expect(out.body?.firstElementChild?.localName).toBe('svg')
    expect(parse(serialize(out), XHTML).querySelector('parsererror')).toBeNull()
  })
  it('strips script URLs and handlers from an SVG resource, however written', () => {
    const svg = parse('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="x()">'
      + '<a xlink:href="java&#9;script:x()"><text>t</text></a>'
      + '<animate attributeName="href" values="x;javascript:y()"/><image href="https://e.invalid/a.png"/></svg>', SVG)
    expect(sandboxContent(svg, SVG, false)).toBe(svg)
    expect(hasHandler(svg)).toBe(false)
    expect(serialize(svg)).not.toMatch(/javascript|e\.invalid/i)
  })
})

// The whole loader: an XSLT stylesheet is dropped before its href would be loaded.
describe('EPUB section loading', () => {
  const files: Record<string, string> = {
    'META-INF/container.xml': `<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles>
      <rootfile full-path="OPS/p.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    'OPS/p.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title></metadata><manifest>
      <item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>
      <item id="s" href="s.svg" media-type="image/svg+xml"/>
      <item id="f" href="f.xml" media-type="application/xml"/>
      <item id="x" href="t.xsl" media-type="text/xml"/>
      </manifest><spine><itemref idref="a"/><itemref idref="s"/><itemref idref="f"/></spine></package>`,
    'OPS/a.xhtml': `<?xml-stylesheet type="text/xml" href="t.xsl"?>${page('<p>a</p>')}`,
    'OPS/s.svg': '<svg xmlns="http://www.w3.org/2000/svg"><rect onclick="x()"/></svg>',
    'OPS/f.xml': '<svg xmlns="http://www.w3.org/2000/svg" onload="x()"/>',
    'OPS/t.xsl': '<xsl:stylesheet xmlns:xsl="http://www.w3.org/1999/XSL/Transform" version="1.0"/>',
  }
  const loaded: string[] = []
  const served: Record<string, { type: string; data: string }> = {}
  let book: any
  beforeAll(async () => {
    ;(URL as any).createObjectURL = () => 'blob:x' // jsdom's Blob isn't Node's
    book = await new EPUB({
      loadText: async (name: string) => (loaded.push(name), files[name] ?? null),
      loadBlob: async () => null,
      getSize: () => 0,
    }).init()
    book.transformTarget.addEventListener('data', (e: any) => {
      served[e.detail.name] = e.detail
    })
    for (const s of book.sections) await s.load()
  })
  it('never loads an XSLT stylesheet', () => {
    expect(loaded).not.toContain('OPS/t.xsl')
    expect(served['OPS/a.xhtml'].data).not.toContain('xml-stylesheet')
  })
  it('serves a spine SVG as XHTML and a foreign-root XML page as text', () => {
    expect(served['OPS/s.svg'].type).toBe(XHTML)
    expect(served['OPS/s.svg'].data).toContain('Content-Security-Policy')
    expect(served['OPS/f.xml'].type).toBe('text/plain')
  })
})
