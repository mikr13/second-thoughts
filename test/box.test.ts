import { strict as assert } from 'node:assert'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { readBox } from '../src/box.ts'
import { seedBox } from '../scripts/seed.ts'

const gateway = 'http://sprite.internal/v1/gateway/box/demo'
const source = { gateway, folderId: '871' }
const receipt = { type: 'file', id: '51', name: 'A.txt', size: 3, file_version: { id: '12' } }
const listing = (entries: unknown[] = [receipt], next_marker: string | null = null) =>
  Response.json({ entries, next_marker })
const select =
  (download: () => Response): typeof fetch =>
  async (url) =>
    String(url).includes('/items?') ? listing() : download()

test('Box reads only directly listed files at pinned versions and follows encoded markers', async () => {
  let pages = 0
  const docs = await readBox(source, async (url, init) => {
    assert.equal(init?.redirect, 'manual')
    assert.equal(init?.headers, undefined)
    assert.equal(init?.method, undefined)
    const u = new URL(String(url))
    if (u.pathname.endsWith('/items')) {
      pages++
      assert.equal(u.pathname, '/v1/gateway/box/demo/2.0/folders/871/items')
      assert.equal(u.searchParams.get('usemarker'), 'true')
      if (u.searchParams.has('marker')) {
        assert.equal(u.searchParams.get('marker'), '+&=')
        return listing([receipt])
      }
      return listing([{ type: 'web_link' }, { type: 'folder' }], '+&=')
    }
    assert.equal(u.href, gateway + '/2.0/files/51/content?version=12')
    return new Response('☃')
  })
  assert.equal(pages, 4)
  assert.deepEqual(docs, [{ id: 'A.txt', fileId: '51', version: '12', text: '☃' }])
})

test('reject account root, untrusted gateway, unsafe versions, unexpected inventory and unsupported files', async () => {
  for (const invalid of [
    { folderId: '0' },
    { folderId: '1/../2' },
    { gateway: 'https://evil/v1/gateway/box' },
    { gateway: gateway + '?token=secret' },
  ]) {
    await assert.rejects(
      readBox({ ...source, ...invalid }, async () => assert.fail()),
      /box_(gateway|folder)/,
    )
  }
  for (const bad of [
    [receipt, receipt],
    [null],
    [{ ...receipt, name: '../x.txt' }],
    [{ ...receipt, name: 'a.pdf' }],
    [{ ...receipt, id: '9?other' }],
    [{ ...receipt, file_version: { id: 'x' } }],
    [{ ...receipt, size: 65537 }],
    Array.from({ length: 26 }, (_, i) => ({ ...receipt, id: String(i + 1), name: i + '.txt' })),
  ]) {
    await assert.rejects(
      readBox(source, async () => listing(bad)),
      /box_(unsupported_file|file_limit|duplicate|inventory)/,
    )
  }
  await assert.rejects(
    readBox(source, async () => Response.json({ entries: [], offset: 0, total_count: 1 })),
    /box_inventory/,
  )
  await assert.rejects(
    readBox(source, async () => Response.json({ entries: [] })),
    /box_marker/,
  )
  await assert.rejects(
    readBox(source, async () => listing([], 'again')),
    /box_page_limit/,
  )
})

test('reject truncation, overlong streams, invalid UTF-8, partial HTTP and injected redirects', async () => {
  for (const download of [
    () => new Response('a'),
    () => new Response('abcd'),
    () => new Response(new Uint8Array([255, 255, 255])),
    () => new Response('abc', { status: 206 }),
    () => Response.redirect('https://example.org/d/signed', 302),
    () => Response.redirect('https://dl.boxcloud.com.evil/d/signed', 302),
    () => new Response('abc', { headers: { 'Content-Length': '4000' } }),
  ])
    await assert.rejects(
      readBox(source, select(download)),
      /box_(size|truncated|unavailable|http_206|redirect)/,
    )
  await assert.rejects(
    readBox(source, async () => {
      throw Error('signed URL secret')
    }),
    { message: 'box_unavailable' },
  )
  await assert.rejects(
    readBox(source, async () => new Response('secret', { status: 429 })),
    { message: 'box_http_429' },
  )
})

test('accept a single Box download redirect', async () => {
  const target = 'https://dl.boxcloud.com/d/1/synthetic/download'
  const docs = await readBox(source, async (u) => {
    if (String(u).includes('/items?')) return listing()
    return u === target ? new Response('abc') : Response.redirect(target, 302)
  })
  assert.equal(docs[0].text, 'abc')
})

test('retry once after change, fail if inventory keeps changing', async () => {
  for (const changesAgain of [false, true]) {
    let inventories = 0
    const request: typeof fetch = async (u) => {
      if (String(u).includes('/items?')) {
        inventories++
        const version = changesAgain ? inventories : Math.min(inventories, 2)
        return listing([{ ...receipt, file_version: { id: String(version) } }])
      }
      return new Response('abc')
    }
    if (changesAgain) await assert.rejects(readBox(source, request), /box_changed/)
    else assert.equal((await readBox(source, request))[0].version, '2')
    assert.equal(inventories, 4)
  }
})

test('seeder creates a fresh folder, uploads five then one or six and never updates existing files', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'second-thoughts-box-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  let name = ''
  let folderId = ''
  let renamed = false
  const uploads: string[] = []
  const request: typeof fetch = async (url, init) => {
    assert.equal(init?.redirect, 'error')
    if (init?.method === 'POST' && url === gateway + '/2.0/folders') {
      const input = JSON.parse(String(init.body))
      assert.equal(input.parent.id, '0')
      assert.notEqual(name, input.name)
      name = input.name
      folderId = folderId ? '124' : '123'
      return Response.json({ id: folderId, type: 'folder', name }, { status: 201 })
    }
    if (String(url).startsWith(gateway + '/2.0/folders/' + folderId + '?fields=')) {
      return Response.json({ id: folderId, type: 'folder', name: renamed ? 'unexpected' : name })
    }
    assert.equal(init?.method, 'POST')
    assert.equal(url, gateway + '/upload/files/content')
    const body = init?.body as FormData
    assert.deepEqual([...body.keys()], ['attributes', 'file'])
    const attributes = JSON.parse(String(body.get('attributes')))
    assert.equal(attributes.parent.id, folderId)
    const file = body.get('file') as File
    assert.equal(file.name, attributes.name)
    if (file.name === 'delivery.txt') assert.match(await file.text(), /was delivered/)
    uploads.push(file.name)
    return Response.json({ entries: [{ name: file.name }] }, { status: 201 })
  }
  const run = (...args: string[]) => seedBox(gateway, args, request, directory)
  await assert.rejects(run('--add-proof', '123'))
  assert.deepEqual(await run('--create-demo', '--initial-only'), { folderId: '123', count: 5 })
  assert.equal(uploads.includes('delivery.txt'), false)
  renamed = true
  await assert.rejects(run('--add-proof', '123'), /no longer matches/)
  renamed = false
  assert.deepEqual(await run('--add-proof', '123'), { folderId: '123', count: 1 })
  assert.deepEqual(await run('--create-demo'), { folderId: '124', count: 6 })
  assert.deepEqual(uploads.slice(0, 6), uploads.slice(6))
})

test('Fly Box short terminal page can omit next_marker, full ambiguous pages cannot', async () => {
  const page =
    (limit: number): typeof fetch =>
    async (url) =>
      String(url).includes('/items?')
        ? Response.json({ entries: [receipt], limit, order: [] })
        : new Response('abc')
  await assert.rejects(readBox(source, page(1)), /box_marker/)
  assert.equal((await readBox(source, page(100)))[0].text, 'abc')
})

test('check decoded size when compressed content-length is larger than the tiny file', async () => {
  const decoded = (data: string) =>
    new Response(data, { headers: { 'content-encoding': 'gzip', 'content-length': '23' } })
  assert.equal(
    (
      await readBox(
        source,
        select(() => decoded('abc')),
      )
    )[0].text,
    'abc',
  )
  await assert.rejects(
    readBox(
      source,
      select(() => decoded('abcd')),
    ),
    /box_size/,
  )
})
