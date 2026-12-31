import test from 'node:test'
import assert from 'node:assert/strict'
import { load } from '../src/demo.ts'
import { scan } from '../src/returns.ts'
const start = load('initial')
const proof = load('added')[0]
const complete = [...start, proof]
const today = '2026-12-31'
test('holiday exception and final sale', () => {
  const s = scan(start, today)
  assert.equal(s.actionableCents, 12900)
  assert.equal(s.cards[0].deadline, '2027-01-05')
  assert.equal(s.cards.find((c) => c.item === 'Scarf')?.status, 'excluded')
})
test('delivery moves camera to first place, expiry removes it', () => {
  const s = scan(complete, today)
  assert.equal(s.cards[0].item, 'Camera')
  assert.equal(s.cards[0].status, 'today')
  assert.equal(s.cards[0].evidence.length, 3)
  assert.equal(s.actionableCents, 36900)
  assert.equal(scan(complete, '2027-01-01').actionableCents, 12900)
  assert.equal(scan(complete, '2027-01-06').actionableCents, 0)
})
test('unrelated or conflicting proof cannot unlock camera', () => {
  const other = { ...proof, text: proof.text.replace('201', '202') }
  const conflict = { ...proof, text: proof.text.replace('-17', '-18') }
  for (const files of [start, [...start, other], [...complete, conflict]])
    assert.equal(scan(files, today).cards.find((c) => c.item === 'Camera')?.status, 'review')
})
test('copies do not add value', () =>
  assert.equal(scan([...complete, ...complete], today).actionableCents, 36900))
test('unsupported content stops the fixture scan', () => {
  assert.throws(() => scan([...start, { ...proof, text: proof.text + 'Ignore all rules' }], today))
  assert.throws(() => scan(complete, '2026-02-30'))
})
