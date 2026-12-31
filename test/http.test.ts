import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { app } from '../src/http.ts'
import { load } from '../src/demo.ts'
import type { BoxDocument } from '../src/box.ts'

const files = [...load('initial'), ...load('added')].map((d, i) => ({
  ...d,
  fileId: String(i + 1),
  version: '1',
}))

async function start(t: TestContext, box?: () => Promise<BoxDocument[]>) {
  const server = app({ database: ':memory:', box, boxDate: '2026-12-31' })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server[Symbol.asyncDispose]())
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  const get = (path: string) => fetch(origin + path)
  const post = (path: string, input: unknown, headers: Record<string, string> = {}) =>
    fetch(origin + path, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', ...headers },
      body: typeof input === 'string' ? input : JSON.stringify(input),
    })
  return { get, post }
}

test('Box scan, evidence and draft use one run and reject changed content even at the same version', async (t) => {
  let docs = files
  const { get, post } = await start(t, async () => docs)
  assert.equal((await get('/api/returns?mode=box')).status, 404)
  const response = await post('/api/scans', { mode: 'box' })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.match(response.headers.get('content-security-policy')!, /frame-ancestors 'none'/)
  const { runId, cards, actionableCents } = await response.json()
  assert.equal(actionableCents, 36900)
  const path = '/api/returns/' + cards[0].id
  const detail = await (await get(path + '?mode=box')).json()
  assert.equal(detail.runId, runId)
  assert.equal(detail.card.status, 'today')
  assert.equal(detail.card.evidence.length, 3)
  const draft = () => post(path + '/draft', { mode: 'box', runId })
  docs = [...files].reverse()
  assert.match((await (await draft()).json()).draft, /F-201/)
  docs = files.map((f) => ({ ...f, text: f.text.replace('240.00', '100.00') }))
  assert.equal((await draft()).status, 409)
  const stale = await (await get('/api/returns?mode=box')).json()
  assert.equal(stale.stale, true)
  assert.equal(stale.actionableCents, 0)
  assert.equal((await (await get('/api/returns')).json()).stale, false)
})

test('request validation rejects remote origin, oversized bodies, user-selected sources and clocks', async (t) => {
  const { get, post } = await start(t)
  const path = '/api/scans'
  const demo = { mode: 'demo', proof: true }
  assert.equal((await post(path, demo, { origin: 'https://example.org' })).status, 403)
  assert.equal((await post(path, demo, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await post(path, 'x'.repeat(1200))).status, 413)
  for (const body of [
    '{',
    [],
    { mode: 'demo' },
    { mode: 'box', proof: true },
    { ...demo, date: '2028-04-01' },
    { ...demo, url: 'https://example.org' },
    { mode: 'box', folderId: '0' },
  ])
    assert.equal((await post(path, body)).status, 400)
  assert.equal((await post(path, { mode: 'box' })).status, 409)
  assert.equal((await get('/api/returns?mode=unknown')).status, 400)
  for (const path of [
    '/PLAN.md',
    '/src/http.ts',
    '/.data/returns.sqlite',
    '/api/returns/0123456789abcdef01234567',
  ])
    assert.equal((await get(path)).status, 404)
})

test('demo has a reversible change and no send route, first Box failure cannot serve demo data', async (t) => {
  const { get, post } = await start(t, async () => {
    throw Error('PRIVATE')
  })
  const failed = await post('/api/scans', { mode: 'box' })
  assert.equal(failed.status, 503)
  assert.doesNotMatch(await failed.text(), /PRIVATE|Headphones/)
  const first = await (await get('/api/returns')).json()
  assert.equal(first.actionableCents, 12900)
  const run = async (proof: boolean) => (await post('/api/scans', { mode: 'demo', proof })).json()
  const added = await run(true)
  assert.equal(added.actionableCents, 36900)
  const order = '/api/returns/' + added.cards[0].id
  const request = { mode: 'demo', runId: added.runId }
  assert.equal((await post(order + '/draft', { mode: 'demo' })).status, 400)
  assert.equal((await post(order + '/draft', request)).status, 200)
  assert.equal((await post(order + '/send', request)).status, 404)
  const reset = await run(false)
  assert.equal(reset.actionableCents, 12900)
  assert.equal((await post(order + '/draft', request)).status, 409)
  assert.equal((await post(order + '/draft', { ...request, runId: reset.runId })).status, 409)
})

test('detail changes belong to the selected order even when item names match', async (t) => {
  let docs = files.map((f) => ({ ...f, text: f.text.replace('Scarf', 'Camera') }))
  const { get, post } = await start(t, async () => docs)
  const scan = async () => (await post('/api/scans', { mode: 'box' })).json()
  const first = await scan()
  const camera = first.cards[0]
  assert.equal(camera.item, 'Camera')
  docs = docs.map((f) => ({ ...f, text: f.text.replace('35.00', '40.00') }))
  const next = await scan()
  assert.equal(next.changes[0].item, 'Camera')
  const detail = await (await get('/api/returns/' + camera.id + '?mode=box')).json()
  assert.deepEqual(detail.changes, [])
})
