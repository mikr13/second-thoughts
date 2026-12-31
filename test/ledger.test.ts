import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from '../src/http.ts'
import { createLedger } from '../src/ledger.ts'
import { providers } from './providers.ts'
import type { Action, Workspace } from '../src/purchases.ts'

async function start(t: TestContext) {
  const wire = providers()
  const server = app({ database: ':memory:' }, wire.options)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server[Symbol.asyncDispose]())
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const base = 'http://127.0.0.1:' + addr.port + '/api/purchases'
  const get = (suffix = '') => fetch(base + suffix)
  const view = async (sample = false): Promise<Workspace> => (await get('?sample=' + Number(sample))).json()
  const post = (workspace: Workspace, action: Record<string, unknown>, origin?: string) =>
    fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
      body: JSON.stringify({ revision: workspace.revision, sample: workspace.sample, ...action }),
    })
  async function change(data: Workspace, action: Action) {
    const response = await post(data, action)
    const body = await response.text()
    assert.equal(response.status, 200, body.slice(0, 128))
    assert.doesNotMatch(body, /fake-mail|fake-carrier|trk_mock|SECRET|private note/)
    return JSON.parse(body) as Workspace
  }
  return { wire, view, get, post, change }
}

test('HTTP sync → split order → opt-in tracker → delivered → return → credit confirmation', async (t) => {
  const { wire, view, change, get, post } = await start(t)
  const initial = await view()
  assert.deepEqual(initial.items, [])
  let data = await change(initial, { action: 'gmail' })
  assert.equal(data.items.length, 2)
  assert.ok(data.lastSync)
  assert.equal(wire.calls.length, 2)
  assert.equal((await post(initial, { action: 'gmail' })).status, 409)
  assert.equal(wire.calls.length, 2)
  const byName = (name: string) => data.items.find((i) => i.item === name)!
  const lamp = () => byName('Brass desk lamp')
  assert.equal(lamp().deadline, undefined)
  assert.equal(lamp().eta, '2026-12-22')
  const id = lamp().id
  assert.equal((await post(data, { action: 'track', id: byName('Cotton waffle throw').id })).status, 502)
  assert.equal(wire.calls.length, 2)
  data = await change(data, { action: 'track', id })
  assert.equal(lamp().shipping, 'in_transit')
  assert.equal(lamp().eta, '2026-12-23')
  assert.equal(lamp().deadline, undefined)
  data = await change(data, { action: 'track', id })
  assert.deepEqual(wire.calls.slice(2), ['POST /v2/trackers', 'GET /v2/trackers/trk_mock'])
  assert.equal(lamp().deliveredAt, '2026-12-22T12:01:46-08:00')
  assert.equal(lamp().deadline, '2027-01-21')
  assert.equal(lamp().eta, undefined)
  assert.equal(byName('Cotton waffle throw').deadline, '2027-01-31')
  assert.equal(byName('Cotton waffle throw').delivered, undefined)
  const event = '/' + id + '/reminder.ics?revision=' + data.revision
  const file = await get(event)
  assert.match(file.headers.get('content-type')!, /text\/calendar/)
  const content = await file.text()
  assert.match(content, /DTSTART:20270121T090000/)
  assert.equal(content.match(/BEGIN:VALARM/g)?.length, 3)
  assert.doesNotMatch(content, /1Z999AA|114-0027000/)
  data = await change(data, { action: 'update', id, fact: { step: 'requested', shipBy: '2027-01-02' } })
  assert.equal((await get(event)).status, 409)
  assert.deepEqual(lamp().reminder, { date: '2027-01-02', kind: 'ship', due: true })
  data = await change(data, { action: 'update', id, fact: { step: 'sent' } })
  assert.equal(lamp().reminder?.kind, 'refund')
  data = await change(data, {
    action: 'import',
    source: 'text',
    text: 'Amazon\nOrder #114-0027000-0062000\nItem: Brass desk lamp\nRefund issued: $62.95\nRefund by: 2027-01-01',
  })
  assert.equal(lamp().step, 'issued')
  assert.equal(lamp().refundCents, 6295)
  assert.equal(lamp().status, 'returning')
  data = await change(data, { action: 'update', id, fact: { step: 'received', refundCents: 5000 } })
  assert.equal(lamp().status, 'returning')
  data = await change(data, { action: 'update', id, fact: { refundCents: 6295 } })
  assert.equal(lamp().status, 'refunded')
  assert.equal(lamp().reminder, undefined)
  data = await change(data, { action: 'remove', id })
  data = await change(data, { action: 'gmail' })
  assert.equal(data.items.length, 1)
  assert.equal(data.items[0].evidence.length, 1)
})

test('failed provider calls are atomic, sample mode never uses a real provider', async (t) => {
  const { wire, view, post, change } = await start(t)
  const owner = await view()
  let sample = await view(true)
  assert.equal(sample.items.length, 5)
  assert.equal(sample.items[0].status, 'today')
  assert.equal(sample.gmail, false)
  assert.equal((await post(sample, { action: 'gmail' })).status, 400)
  assert.equal((await post(owner, { action: 'reset' })).status, 400)
  assert.equal((await post(sample, { action: 'reset', revision: owner.revision })).status, 409)
  const id = sample.items.find((i) => i.item === 'USB-C hub')!.id
  sample = await change(sample, { action: 'track', id })
  assert.equal(sample.items.find((i) => i.id === id)?.deadline, '2027-01-30')
  sample = await change(sample, { action: 'reset' })
  assert.equal(sample.items.find((i) => i.id === id)?.deadline, undefined)
  assert.equal(wire.calls.length, 0)
  const synced = await change(owner, { action: 'gmail' })
  wire.fail(true)
  for (const action of [
    { action: 'gmail' },
    { action: 'track', id: synced.items.find((i) => i.carrier === 'UPS')!.id },
  ]) {
    const response = await post(synced, action)
    assert.equal(response.status, 502)
    assert.doesNotMatch(await response.text(), /SECRET|fake-mail/)
    const { message, ...saved } = synced
    assert.deepEqual(await view(), saved, 'ledger unchanged')
  }
})

test('malformed or fabricated fields and cross-site writes are rejected', async (t) => {
  const { wire, view, get, post } = await start(t)
  const owner = await view()
  assert.equal((await get('?sample=maybe')).status, 400)
  assert.equal((await post(owner, { action: 'gmail' }, 'https://attacker.invalid')).status, 403)
  assert.equal((await post(owner, { action: 'import', text: 'x'.repeat(65537), source: 'text' })).status, 413)
  const add = { merchant: 'eBay', order: 'abc', item: 'Coat' }
  for (const data of [
    { action: 'import', source: 'gmail', text: 'bad' },
    { action: 'import', source: 'text', text: 'bad' },
    { action: 'gmail', url: 'https://test.invalid' },
    { action: 'track', tracking: 'secret' },
    { action: 'sync' },
    { action: 'toString' },
    { action: '__proto__' },
    ...[
      { cents: 1.5 },
      { purchased: '2026-02-30' },
      { item: 'new\nline' },
      { source: 'carrier' },
      { step: 'paid' },
      { merchant: 'Other' },
      { delivered: '2027-01-01' },
      { refundCents: -1 },
      { days: 21 },
      { order: null },
      { tracking: 'https://tracker/' },
      { carrier: {} },
    ].map((f) => ({ action: 'add', fact: { ...add, ...f } })),
  ])
    assert.equal((await post(owner, data)).status, 400, JSON.stringify(data))
  assert.deepEqual(await view(), owner)
  assert.equal(wire.calls.length, 0)
})

test('restart persists owner items, re-evaluates calendar days and sync only updates opt-in tracking', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'second-thoughts-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const database = join(dir, 'saved.sqlite')
  const wire = providers()
  const options = { ...wire.options, database }
  let store = createLedger(options)
  const stats = await store.sync()
  assert.deepEqual(stats, { mail: true, shipments: 0, errors: 0 })
  const id = store.view(false).items.find((i) => i.carrier === 'UPS')!.id
  const data = await store.change({
    action: 'track',
    id,
    sample: false,
    revision: store.view(false).revision,
  })
  store.close()
  store = createLedger(options)
  assert.equal(store.view(false).revision, data.revision)
  assert.deepEqual(await store.sync(), { mail: true, shipments: 1, errors: 0 })
  assert.deepEqual(await store.sync(), { mail: true, shipments: 0, errors: 0 })
  store.close()
  store = createLedger({ ...options, now: () => new Date('2027-01-22T08:01:00Z') })
  assert.equal(store.view(false).items.find((i) => i.id === id)?.status, 'expired')
  assert.equal(store.view(true).today, '2026-12-31')
  store.close()
  assert.doesNotMatch(readFileSync(database).toString(), /fake-carrier|fake-mail|private note|SECRET/)
})

test('calendar folding, escaping and manual delivery correction', () => {
  const db = createLedger({ database: ':memory:', now: () => new Date('2026-12-31T20:00:00Z') })
  return (async () => {
    let data = await db.change({
      action: 'add',
      sample: false,
      revision: db.view(false).revision,
      fact: {
        merchant: 'Walmart',
        order: '#123',
        item: 'Coffee, tea; ' + 'é'.repeat(100),
        days: 14,
        anchor: 'delivery',
        eta: '2027-01-01',
      },
    })
    const id = data.items[0].id
    assert.equal(data.items[0].deadline, undefined)
    data = await db.change({
      action: 'update',
      id,
      sample: false,
      revision: data.revision,
      fact: { delivered: '2026-12-17' },
    })
    assert.equal(data.items[0].status, 'today')
    const lines = db.calendar(false, id, data.revision).split('\r\n')
    assert.ok(lines.every((l) => Buffer.byteLength(l) <= 75))
    assert.ok(lines.join('').includes('Coffee\\, tea\\;'))
    assert.equal(data.gmail, false)
    assert.equal(data.tracking, false)
  })().finally(() => db.close())
})

test('unmatched notice can be inspected and dismissed, removing one line never assigns it to the other', async () => {
  const ledger = createLedger({ database: ':memory:' })
  try {
    let state = ledger.view(false)
    const change = async (action: Action) => {
      state = await ledger.change({ ...action, sample: false, revision: state.revision })
    }
    const notice = 'Amazon\nOrder #111-1111111-1111111\nDelivered: 2026-12-01'
    await change({ action: 'import', text: notice, source: 'text' })
    assert.equal(state.unmatched, 1)
    assert.equal(state.pending?.[0].delivered, '2026-12-01')
    await change({ action: 'dismiss', index: 0 })
    assert.equal(state.unmatched, 0)
    await change({
      action: 'import',
      source: 'text',
      text: 'Amazon\nOrder #111-1111111-1111111\nItem: Mug\nPrice: $10.00\nItem: Vase\nPrice: $11.00',
    })
    await change({ action: 'import', source: 'text', text: notice })
    assert.equal(state.unmatched, 1)
    await change({ action: 'remove', id: state.items[0].id })
    await change({ action: 'import', source: 'text', text: notice })
    assert.equal(state.items[0].delivered, undefined)
    assert.equal(state.unmatched, 1)
  } finally {
    ledger.close()
  }
})

test('carrier-scoped registrations survive auto-detection and a repeated status after an exception', async () => {
  const methods: string[] = []
  const ledger = createLedger({
    database: ':memory:',
    easyPostKey: 'fake',
    request: async (url, options) => {
      methods.push(String(options?.method))
      const status = methods.length === 2 ? 'failure' : 'in_transit'
      const carrier = methods.length < 4 ? 'UPS' : 'USPS'
      const id = carrier === 'UPS' ? 'trk_first' : 'trk_second'
      if (options?.method === 'GET') assert.ok(String(url).endsWith('/' + id))
      return Response.json({
        id,
        object: 'Tracker',
        mode: 'production',
        tracking_code: '001122334455',
        carrier,
        status,
      })
    },
  })
  try {
    let data = ledger.view(false)
    const change = async (action: Action) => {
      data = await ledger.change({ ...action, sample: false, revision: data.revision })
    }
    await change({
      action: 'add',
      fact: { merchant: 'Walmart', order: '9876543', item: 'Frames', tracking: '001122334455' },
    })
    const id = data.items[0].id
    await change({ action: 'track', id })
    assert.equal(data.items[0].carrier, 'UPS')
    await change({ action: 'track', id })
    assert.equal(data.items[0].shipping, 'exception')
    await change({ action: 'track', id })
    assert.equal(data.items[0].shipping, 'in_transit')
    await change({ action: 'update', id, fact: { carrier: 'USPS' } })
    assert.deepEqual(await ledger.sync(), { mail: false, shipments: 0, errors: 0 })
    await change({ action: 'track', id })
    assert.equal(data.items[0].carrier, 'USPS')
    assert.deepEqual(methods, ['POST', 'GET', 'GET', 'POST'])
  } finally {
    ledger.close()
  }
})

test('overlapping writes cannot trigger a second carrier registration or clobber a new revision', async () => {
  let resume!: () => void
  const waiting = new Promise<void>((resolve) => {
    resume = resolve
  })
  const wire = providers()
  const ledger = createLedger({
    ...wire.options,
    request: async (url, options) => {
      if (options?.method === 'POST') await waiting
      return wire.options.request(url, options)
    },
  })
  try {
    const state = await ledger.change({
      action: 'gmail',
      sample: false,
      revision: ledger.view(false).revision,
    })
    const input = {
      action: 'track',
      sample: false,
      revision: state.revision,
      id: state.items.find((i) => i.carrier === 'UPS')!.id,
    }
    const first = ledger.change(input)
    await assert.rejects(ledger.change(input), /Refresh/)
    resume()
    const result = await first
    await assert.rejects(ledger.change(input), /Refresh/)
    assert.deepEqual(ledger.view(false).revision, result.revision)
    assert.equal(wire.calls.filter((call) => call.startsWith('POST')).length, 1)
  } finally {
    ledger.close()
  }
})

test('Gmail bounded continuation keeps the range stable and advances only after its final page', async () => {
  let date = '2026-12-31T17:00:00Z'
  const wire = providers()
  const queries: URL[] = []
  const ledger = createLedger({
    ...wire.options,
    now: () => new Date(date),
    request: async (url, init) => {
      const u = new URL(String(url))
      if (u.pathname.endsWith('/messages')) {
        queries.push(u)
        if (queries.length === 1)
          return Response.json({
            messages: Array.from({ length: 50 }, (_, i) => ({ id: 'msg' + i })),
            nextPageToken: 'secret-cursor',
          })
        return Response.json({ messages: [{ id: 'm1' }] })
      }
      if (/msg\d+$/.test(u.pathname))
        return Response.json({ id: u.pathname.split('/').at(-1), payload: {}, internalDate: '123' })
      return wire.options.request(url, init)
    },
  })
  try {
    assert.deepEqual(await ledger.sync(), { mail: true, shipments: 0, errors: 0, moreMail: true })
    const first = ledger.view(false)
    assert.equal(first.moreMail, true)
    assert.doesNotMatch(JSON.stringify(first), /secret-cursor/)
    assert.equal(first.lastSync, undefined)
    date = '2026-12-31T19:00:00Z'
    await ledger.sync()
    const second = ledger.view(false)
    assert.equal(second.moreMail, false)
    assert.equal(second.lastSync, '2026-12-31T17:00:00.000Z')
    assert.equal(second.items.length, 2)
    assert.equal(queries[1].searchParams.get('q'), queries[0].searchParams.get('q'))
    assert.equal(queries[1].searchParams.get('pageToken'), 'secret-cursor')
    await ledger.sync()
    assert.match(
      queries[2].searchParams.get('q')!,
      new RegExp('after:' + Date.parse('2026-12-31T16:00:00Z') / 1000),
    )
  } finally {
    ledger.close()
  }
})

test('UTC proof converges with a Pacific delivery scan across midnight', async () => {
  const wire = providers()
  const db = createLedger(wire.options)
  try {
    await db.sync()
    const data = db.view(false)
    const id = data.items.find((i) => i.carrier === 'UPS')!.id
    await db.change({ action: 'track', id, sample: false, revision: data.revision })
    await db.sync()
    const imported = await db.change({
      action: 'import',
      source: 'text',
      text: 'Amazon\nOrder #114-0027000-0062000\nTracking number: 1Z999AA10123456784\nDelivered: 2026-12-23T03:01:00Z',
      sample: false,
      revision: db.view(false).revision,
    })
    const item = imported.items.find((i) => i.id === id)!
    assert.equal(item.delivered, '2026-12-22')
    assert.equal(item.deadline, '2027-01-21')
    assert.equal(item.status, 'open')
  } finally {
    db.close()
  }
})
