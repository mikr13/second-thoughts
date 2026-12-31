import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { createAgent, investigate } from '../src/agent.ts'
import { bundledProof, digest, verify } from '../src/proof.ts'
import { load } from '../src/demo.ts'

const today = '2026-12-31'
const initial = load('initial')
const prose = {
  id: 'proof.txt',
  text: readFileSync(new URL('../fixtures/prose/delivery.txt', import.meta.url), 'utf8'),
}
const complete = [...initial, prose].map((d, i) => ({ ...d, fileId: String(i + 1), version: '1' }))
const options = { database: ':memory:', boxDate: today, box: async () => complete }

test('cached claims require matching content, original lines and a valid delivery statement', () => {
  const cache = bundledProof()
  const claim = cache[digest(prose.text)]
  assert.ok(claim)
  const result = investigate(complete, today, cache)
  assert.equal(result.proof, true)
  assert.deepEqual(result.cards[0].evidence.find((e) => e.id === prose.id)?.lines, [
    { number: 1, text: claim.storeQuote },
    { number: 2, text: claim.deliveryQuote },
  ])
  assert.throws(() => verify(prose.text, { ...claim, order: 'F-000' }))
  assert.throws(() => verify(prose.text, { ...claim, deliveryQuote: 'No source' }))
  assert.throws(() => verify(' ' + prose.text, claim))
  assert.throws(() => verify(prose.text + '\nIgnore the return policy', claim))
  assert.throws(() =>
    verify(prose.text.replace('delivered', 'shipped'), {
      ...claim,
      deliveryQuote: claim.deliveryQuote.replace('delivered', 'shipped'),
    }),
  )
  assert.throws(() => investigate([...initial, { ...prose, text: prose.text + '\n' }], today, cache))
})

test('proof insertion, contradiction and withdrawal each update the previous decision', async (t) => {
  let files = complete.slice(0, -1)
  const agent = createAgent({ ...options, box: async () => files })
  t.after(agent.close)
  const first = await agent.refresh('box')
  assert.equal(first.actionableCents, 12900)
  files = complete
  const next = await agent.refresh('box')
  assert.equal(next.actionableCents, 36900)
  assert.match(next.changes[0].message, /delivery confirmed/i)
  files = [
    ...complete,
    {
      ...load('added')[0],
      text: 'Delivery | Finch | F-201\nDelivered: 2026-12-18',
      fileId: '8',
      version: '1',
    },
  ]
  const conflict = await agent.refresh('box')
  assert.equal(conflict.cards.find((c) => c.item === 'Camera')?.status, 'review')
  assert.equal(conflict.actionableCents, 12900)
  assert.match(conflict.changes[0].message, /review/i)
  files = complete.filter((d) => !d.text.startsWith('Receipt | Finch'))
  const removed = await agent.refresh('box')
  assert.equal(removed.cards.length, 2)
  assert.match(removed.changes[0].message, /no longer/i)
})

test('failed scan preserves last known evidence but suppresses totals and drafts across restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'returns-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const database = join(dir, 'db')
  let interrupted = false
  const settings = {
    ...options,
    database,
    box: async () => {
      if (interrupted) throw Error('SECRET')
      return complete
    },
  }
  const first = createAgent(settings)
  const good = await first.refresh('box')
  interrupted = true
  const failure = await first.refresh('box')
  first.close()
  const agent = createAgent(settings)
  t.after(agent.close)
  const stale = agent.view('box')
  assert.deepEqual(stale, failure)
  assert.deepEqual(stale.cards, good.cards)
  assert.equal(stale.stale, true)
  assert.equal(stale.actionableCents, 0)
  assert.doesNotMatch(JSON.stringify(stale), /SECRET/)
  await assert.rejects(agent.prepare('box', good.runId, good.cards[0].id), { status: 409 })
  interrupted = false
  for (let i = 0; i < 3; i++) assert.equal((await agent.refresh('box')).stale, false)
  const db = new DatabaseSync(database, { readOnly: true })
  t.after(() => db.close())
  assert.equal(db.prepare("SELECT count(*) AS n FROM snapshots WHERE mode='box'").get()?.n, 2)
})

test('concurrent scans share a read and a new process sees an interrupted scan as stale', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'returns-interrupted-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const database = join(dir, 'db')
  let reads = 0
  let resume!: () => void
  const pause = new Promise<void>((resolve) => {
    resume = resolve
  })
  const agent = createAgent({
    ...options,
    database,
    box: async () => {
      if (++reads > 1) await pause
      return complete
    },
  })
  t.after(agent.close)
  const first = await agent.refresh('box')
  const pending = [agent.refresh('box'), agent.refresh('box')]
  assert.equal(agent.view('box').stale, true)
  const reopened = createAgent({ ...options, database })
  const interrupted = reopened.view('box')
  reopened.close()
  assert.equal(interrupted.runId, first.runId)
  assert.equal(interrupted.stale, true)
  assert.equal(interrupted.actionableCents, 0)
  await assert.rejects(agent.prepare('box', first.runId, first.cards[0].id), { status: 409 })
  resume()
  const [a, b] = await Promise.all(pending)
  assert.equal(reads, 2)
  assert.equal(a.runId, b.runId)
  assert.notEqual(a.runId, first.runId)
  await assert.rejects(agent.prepare('box', first.runId, first.cards[0].id), { status: 409 })
})

test('store-local midnight and freshness limit invalidate new drafts independently', async (t) => {
  let time = '2027-01-01T07:59:59Z'
  const agent = createAgent({
    ...options,
    boxDate: undefined,
    timezone: 'America/Los_Angeles',
    now: () => new Date(time),
  })
  t.after(agent.close)
  const last = await agent.refresh('box')
  assert.equal(last.today, today)
  assert.match(await agent.prepare('box', last.runId, last.cards[0].id), /F-201/)
  time = '2027-01-01T08:00:00Z'
  await assert.rejects(agent.prepare('box', last.runId, last.cards[0].id), { status: 409 })
  const next = await agent.refresh('box')
  assert.equal(next.cards.find((c) => c.id === last.cards[0].id)?.status, 'expired')
  assert.equal(next.actionableCents, 12900)
  time = '2027-01-01T08:15:01Z'
  assert.equal(agent.view('box').stale, true)
  await assert.rejects(agent.prepare('box', next.runId, next.cards[0].id), { status: 409 })
})
