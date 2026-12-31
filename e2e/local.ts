// Only this test entry point supplies a fake Box gateway.
import { readFileSync } from 'node:fs'
import { load } from '../src/demo.ts'
import { app } from '../src/http.ts'
import { readBox } from '../src/box.ts'

const docs = load('initial').concat({
  id: 'delivery.txt',
  text: readFileSync('fixtures/prose/delivery.txt', 'utf8'),
})
const box = () =>
  readBox({ gateway: 'http://sprite.internal/v1/gateway/box/test', folderId: '112' }, async (value) => {
    const url = new URL(String(value))
    if (url.pathname.endsWith('/112/items'))
      return Response.json({
        entries: docs.map((d, i) => ({
          type: 'file',
          id: String(i + 1),
          name: d.id,
          size: Buffer.byteLength(d.text),
          file_version: { id: '42' },
        })),
        limit: 100,
        order: [],
      })
    const match = url.pathname.match(/files\/(\d+)\/content$/)
    if (!match || url.searchParams.get('version') !== '42') throw Error('Unexpected mock gateway call')
    return new Response(docs[Number(match[1]) - 1].text)
  })
app({ database: ':memory:', box, boxDate: '2026-12-31' }).listen(3193, '127.0.0.1')
