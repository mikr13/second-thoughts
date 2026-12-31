import { strict as assert } from 'node:assert'

const base = process.env.CHECK_URL ?? 'http://127.0.0.1:8080'
const stage = process.argv[2]
if (!['initial', 'complete', 'restart'].includes(stage)) throw Error('Expected initial, complete or restart')
const get = async (path: string, body?: object) => {
  const r = await fetch(
    base + path,
    body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {},
  )
  assert.equal(r.status, 200, path + ' status ' + r.status)
  return r.json()
}
const mode = 'box'
const scan = stage === 'restart' ? await get('/api/returns?mode=box') : await get('/api/scans', { mode })
assert.equal(scan.stale, false, scan.error)
assert.equal(scan.mode, 'box')
assert.equal(scan.today, '2026-12-31')
assert.equal(scan.cards.length, 3)
assert.equal(scan.simulated, true)
assert.equal(scan.documentCount, stage === 'initial' ? 5 : 6)
assert.equal(scan.actionableCents, stage === 'initial' ? 12900 : 36900)
const camera = scan.cards.find((card: { order: string }) => card.order === 'F-201')
assert.equal(camera.status, stage === 'initial' ? 'review' : 'today')
if (stage !== 'initial') {
  assert.equal(scan.cards[0].order, 'F-201')
  const { card } = await get('/api/returns/' + camera.id + '?mode=box')
  assert.equal(card.delivered, '2026-12-17')
  assert.equal(card.evidence.length, 3)
  assert.match(JSON.stringify(card.evidence), /Your order F-201 was delivered on 2026-12-17\./)
  if (stage === 'complete') assert.match(JSON.stringify(scan.changes), /Delivery confirmed/)
}
console.log(
  JSON.stringify({
    stage,
    mode: scan.mode,
    documents: scan.documentCount,
    eligibleCents: scan.actionableCents,
    camera: camera.status,
    scannedAt: scan.scannedAt,
  }),
)
