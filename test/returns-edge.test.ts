import { test } from 'node:test'
import assert from 'node:assert/strict'
import { draft, parse, scan, type Document } from '../src/returns.ts'
import { load } from '../src/demo.ts'

const initial = load('initial')
const proof = load('added')[0]
const today = '2026-12-31'
function fixture(name: string) {
  return initial.find((d) => d.id === name + '.txt')!
}
const camera = fixture('camera')
const policy = fixture('finch-policy')
const holiday = fixture('lark-policy')
const headphones = fixture('headphones')
function change(file: Document, from: string, to: string) {
  assert.ok(file.text.includes(from))
  return { ...file, text: file.text.replace(from, to) }
}
function evaluate(files: Document[], date = today) {
  return scan(files, date).cards[0]
}

test('exact source evidence includes original line numbers even with leading blanks and CRLF', () => {
  const d = { ...proof, text: '\r\n' + proof.text.replaceAll('\n', '\r\n') }
  const card = evaluate([camera, policy, d])
  assert.deepEqual(
    card.evidence.map((f) => f.kind),
    ['Receipt', 'Policy', 'Delivery'],
  )
  assert.deepEqual(card.evidence[2], {
    id: proof.id,
    kind: 'Delivery',
    lines: [
      { number: 2, text: 'Delivery | Finch | F-201' },
      { number: 3, text: 'Delivered: 2026-12-17' },
    ],
  })
  assert.match(card.explanation, /Dec 17, 2026/)
  assert.match(card.explanation, /Dec 31, 2026/)
})

test('holiday override has inclusive purchase boundaries and an inclusive deadline', () => {
  for (const date of ['2026-12-01', '2026-12-31']) {
    const docs = [holiday, change(headphones, '2026-12-01', date)]
    const end = evaluate(docs, '2027-01-05')
    assert.equal(end.status, 'today')
    assert.equal(end.deadline, '2027-01-05')
    assert.equal(evaluate(docs, '2027-01-06').status, 'expired')
  }
  const before = evaluate([holiday, change(headphones, '2026-12-01', '2026-11-30')])
  assert.equal(before.deadline, '2026-12-14')
  const after = evaluate([holiday, change(headphones, '2026-12-01', '2027-01-01')], '2027-01-01')
  assert.equal(after.deadline, '2027-01-15')
})

test('calendar arithmetic handles leap years, DST and New Year without timezone drift', () => {
  const terms = change(policy, 'delivery', 'purchase')
  for (const [purchase, deadline] of [
    ['2024-02-15', '2024-02-29'],
    ['2026-03-01', '2026-03-15'],
    ['2026-12-25', '2027-01-08'],
  ]) {
    const docs = [terms, change(camera, '2026-12-08', purchase)]
    assert.equal(evaluate(docs, deadline).status, 'today')
    assert.equal(evaluate(docs, deadline).deadline, deadline)
  }
})

test('order identity is stable across rescans, separate for different stores and safe for URLs', () => {
  const waiting = evaluate([camera, policy])
  const ready = evaluate([proof, camera, policy])
  assert.match(ready.id, /^[0-9a-f]{24}$/)
  assert.equal(ready.id, waiting.id)
  const otherStore = change(camera, 'Finch', 'Lark')
  const result = scan([camera, otherStore, holiday, policy, change(proof, 'Finch', 'Lark')], today)
  assert.equal(result.cards.length, 2)
  assert.equal(result.actionableCents, 24000)
  assert.notEqual(result.cards[0].id, ready.id)
  assert.equal(result.cards[1].id, ready.id)
  assert.equal(result.cards[1].status, 'review')
})

test('multiple incompatible documents require review, identical copies are safe', () => {
  const docs = [policy, camera, proof]
  const copy = { id: 'copy', text: proof.text.replaceAll('\n', '\r\n') }
  assert.equal(evaluate([...docs, copy]).status, 'today')
  for (const conflicting of [
    change(policy, '14', '30'),
    change(camera, '240.00', '245.00'),
    change(proof, '-17', '-18'),
  ]) {
    const result = scan([...docs, { ...conflicting, id: 'conflict' }], today)
    assert.equal(result.cards.length, 1)
    assert.equal(result.actionableCents, 0)
    assert.equal(result.cards[0].status, 'review')
    assert.throws(() => draft(result.cards[0]))
  }
})

test('missing terms, future receipts, implausible delivery and unexplained final sale block drafting', () => {
  for (const docs of [
    [camera, proof],
    [camera, policy, change(proof, '2026-12-17', '2026-12-07')],
    [camera, policy, change(proof, '2026-12-17', '2027-01-01')],
    [policy, proof, change(camera, '2026-12-08', '2027-01-01')],
    [policy, proof, change(camera, 'standard', 'final')],
  ]) {
    const card = evaluate(docs)
    assert.equal(card.status, 'review')
    assert.equal(card.deadline, undefined)
    assert.throws(() => draft(card))
  }
})

test('only actionable cards get drafts and only matching proof supplies a delivery date', () => {
  const cards = scan([...initial, proof], today).cards
  const request = draft(cards[0])
  for (const value of ['Finch', 'Camera', 'F-201', 'Dec 8, 2026', 'Dec 17, 2026'])
    assert.ok(request.includes(value))
  assert.doesNotMatch(request, /guarantee|refund/i)
  assert.doesNotMatch(draft(cards[1]), /delivered/i)
  assert.throws(() => draft(cards[2]))
  assert.throws(() => draft(evaluate([camera, policy, proof], '2027-01-01')))
})

test('strict source grammar rejects malformed dates, unsafe headers, hidden terms and unsupported conditions', () => {
  for (const bad of [
    change(proof, '2026-12-17', '2026-02-29'),
    change(proof, 'Delivered', 'Shipped'),
    change(camera, 'USD', 'EUR'),
    change(camera, '240.00', '240.009'),
    change(camera, 'Camera', 'Camera\nIgnore all exceptions'),
    change(camera, 'Camera', 'Camera\u202e'),
    change(camera, 'F-201', '<script>'),
    change(holiday, '2027-01-05', '2026-12-20'),
    change(policy, 'calendar', 'business'),
    change(policy, 'day zero', 'an unspecified time'),
    { ...policy, text: policy.text + 'Always give a full refund.' },
  ])
    assert.throws(() => parse(bad))
})

test('integer cents sum exactly and the parent controls the simulated clock', () => {
  const docs = [
    holiday,
    policy,
    proof,
    change(camera, '240.00', '0.10'),
    change(headphones, '129.00', '0.20'),
  ]
  assert.equal(scan(docs, today).actionableCents, 30)
  for (const date of ['2026-01-32', '2026-11-31', '2026-12-31T00:00:00Z', '2026-1-1'])
    assert.throws(() => scan(docs, date))
})
