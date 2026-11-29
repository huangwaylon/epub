import { describe, it, expect } from 'vitest'
// @ts-ignore — vendored JS module, no type declarations
import { routeType, inertType } from './epub.js'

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
