// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
// @ts-ignore — vendored JS module, no type declarations
import { makeBook } from './view.js'

// TSUZURI PATCH (14): only a zip EPUB opens; other formats' loaders would skip PATCH 13.
describe('makeBook', () => {
  const file = (bytes: Uint8Array, name: string) => new File([bytes as BlobPart], name)
  it('rejects a MOBI named .epub', async () => {
    const mobi = new Uint8Array(100)
    mobi.set(new TextEncoder().encode('BOOKMOBI'), 60)
    await expect(makeBook(file(mobi, 'book.epub'))).rejects.toThrow('Not an EPUB')
  })
  it('rejects an FB2', async () => {
    const fb2 = new TextEncoder().encode('<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0"/>')
    await expect(makeBook(file(fb2, 'book.fb2'))).rejects.toThrow('Not an EPUB')
  })
})
