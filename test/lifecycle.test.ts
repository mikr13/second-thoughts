import { strict as assert } from 'node:assert'
import test from 'node:test'
import { lifecycle, purchaseId } from '../src/lifecycle.ts'
import { merchants, type Fact } from '../src/purchases.ts'

const today = '2026-12-31'
const identity = { merchant: 'eBay', order: '12-12345-12345' } as const
function notice(data: Partial<Fact> = {}): Fact {
  return { ...identity, source: 'gmail', quote: 'Synthetic notice', ...data }
}
function line(data: Partial<Fact> = {}): Fact {
  return notice({ item: 'Camera strap', ...data })
}
function manual(data: Partial<Fact> = {}): Fact {
  return line({ source: 'manual', at: '2026-12-31T12:30:00Z', ...data })
}
const receipt = line({ purchased: '2026-12-01', cents: 2000, days: 14, anchor: 'delivery' })
const first = (...facts: Fact[]) => lifecycle(facts, today).items[0]

test('merchant, order and normalized item identify one line, including duplicate evidence', () => {
  const facts = [
    receipt,
    { ...receipt },
    line({ item: '  CAMERA  strap ' }),
    line({ merchant: 'Temu' }),
    line({ order: '99-88888-77777' }),
  ]
  const { items, unmatched } = lifecycle(facts, today)
  assert.equal(items.length, 3)
  assert.equal(unmatched, 0)
  assert.equal(items.find((i) => i.id === purchaseId(receipt))?.cents, 2000)
  assert.equal(purchaseId(facts[2]), purchaseId(receipt))
  assert.notEqual(purchaseId(facts[3]), purchaseId(receipt))
  assert.throws(() => purchaseId(notice()))
})

test('ambiguous notices and unattached carrier events stay unmatched, even if delivery was imported first', () => {
  const shipped = notice({ tracking: 'ABC123', shipping: 'shipped' })
  const carrier = notice({ tracking: 'ABC123', source: 'carrier', delivered: '2026-12-17' })
  const update = notice({ step: 'issued', refundCents: 2000 })
  const all = [
    carrier,
    update,
    shipped,
    receipt,
    line({ item: 'Camera' }),
    notice({ order: '12-88888-77777' }),
  ]
  const { items, unmatched } = lifecycle(all, today)
  assert.equal(items.length, 2)
  assert.equal(unmatched, 4)
  assert.ok(items.every((i) => !i.delivered && !i.step && !i.tracking))
  const single = lifecycle([carrier, receipt, shipped], today)
  assert.equal(single.unmatched, 0)
  assert.equal(single.items[0].status, 'today')
  assert.ok(single.items[0].evidence.includes(carrier))
  assert.equal(lifecycle([carrier, receipt], today).unmatched, 1)
})

test('split shipments retain independent delivery, ETA and return dates, shared parcel never multiplies a refund', () => {
  const strap = { ...receipt, tracking: 'ABC123' }
  const camera = { ...receipt, item: 'Camera', tracking: 'XYZ789' }
  const delivery = notice({
    tracking: 'ABC123',
    delivered: '2026-12-17',
    deliveredAt: '2026-12-17T14:00:00-08:00',
    source: 'carrier',
  })
  const label = notice({ tracking: 'XYZ789', shipping: 'out_for_delivery', eta: '2026-12-31' })
  const {
    items: [due, waiting],
  } = lifecycle([camera, delivery, label, strap], today)
  assert.equal(due.item, strap.item)
  assert.equal(due.deadline, today)
  assert.equal(due.deliveredAt, delivery.deliveredAt)
  assert.equal(waiting.item, camera.item)
  assert.equal(waiting.shipping, 'out_for_delivery')
  assert.equal(waiting.eta, today)
  assert.equal(waiting.deadline, undefined)
  assert.equal(waiting.reminder, undefined)
  const shared = lifecycle(
    [
      strap,
      { ...camera, tracking: 'ABC123' },
      delivery,
      notice({ tracking: 'ABC123', step: 'issued', refundCents: 2500 }),
    ],
    today,
  )
  assert.equal(shared.unmatched, 1)
  assert.ok(shared.items.every((i) => i.status === 'today' && i.refundCents === undefined))
})

test('no automatic store-wide eligibility, exact item dates outrank standard windows', () => {
  for (const merchant of merchants) {
    const item = first(line({ merchant, purchased: '2026-12-16' }))
    assert.equal(item.status, 'review')
    assert.equal(item.deadline, undefined)
    assert.equal(item.reminder, undefined)
    assert.equal(first(line({ merchant, finalSale: true })).status, 'excluded')
  }
  const override = line({ deadline: '2027-01-15' })
  const resolved = first(receipt, override, notice({ delivered: '2026-12-17' }))
  assert.equal(resolved.deadline, '2027-01-15')
  assert.equal(resolved.status, 'open')
  assert.equal(resolved.reminder?.due, false)
  assert.equal(first(override, line({ finalSale: true })).status, 'review')
})

test('inclusive deadline, three-day nudges, leap day and calendar rollover', () => {
  const facts = [line({ days: 3, anchor: 'purchase', purchased: '2026-12-31' })]
  assert.deepEqual(lifecycle(facts, today).items[0].reminder, {
    kind: 'return',
    date: '2027-01-03',
    due: true,
  })
  assert.equal(lifecycle(facts, '2027-01-03').items[0].status, 'today')
  const expired = lifecycle(facts, '2027-01-04').items[0]
  assert.equal(expired.status, 'expired')
  assert.equal(expired.reminder, undefined)
  const leap = first(line({ purchased: '2024-02-28', days: 1, anchor: 'purchase' }))
  assert.equal(leap.deadline, '2024-02-29')
  assert.throws(() => lifecycle(facts, '2026-02-29'))
})

test('invalid or contradictory dates, windows and tracking IDs require review unless corrected', () => {
  for (const extra of [
    [notice({ delivered: '2027-01-01' })],
    [notice({ delivered: '2026-11-30' })],
    [notice({ delivered: '2026-12-32' })],
    [notice({ delivered: '2026-12-10' }), notice({ delivered: '2026-12-11' })],
    [line({ deadline: '2027-01-05' }), line({ deadline: '2027-01-07' })],
    [line({ deadline: '2026-11-30' })],
    [line({ days: 30, anchor: 'purchase' })],
    [line({ tracking: 'ABC123' }), line({ tracking: 'XYZ789' })],
    [line({ purchased: '2027-01-07' })],
  ]) {
    const item = first(receipt, ...extra)
    assert.equal(item.status, 'review')
    assert.equal(item.deadline, undefined)
    assert.equal(item.reminder, undefined)
  }
  const corrected = first(
    receipt,
    line({ deadline: '2027-01-03' }),
    manual({ deadline: '2027-01-01' }),
    line({ deadline: '2027-01-08' }),
  )
  assert.equal(corrected.deadline, '2027-01-01')
  assert.equal(
    first(receipt, notice({ delivered: '2026-12-01' }), manual({ delivered: '2026-12-17' })).status,
    'today',
  )
})

test('delivery is never inferred from ETA, exceptions clear estimates, confirmed arrivals survive old scans', () => {
  const eta = notice({ shipping: 'shipped', eta: '2026-12-17', at: '2026-12-15T10:00:00Z' })
  assert.equal(first(receipt, eta).status, 'review')
  assert.equal(first(receipt, eta).delivered, undefined)
  assert.equal(
    first(receipt, notice({ shipping: 'exception', at: '2026-12-16T10:00:00Z' }), eta).eta,
    undefined,
  )
  const confirmed = first(receipt, notice({ delivered: '2026-12-17' }), eta)
  assert.equal(confirmed.shipping, 'delivered')
  assert.equal(confirmed.eta, undefined)
  assert.equal(confirmed.deadline, today)
})

test('return request replaces calendar alert and Temu postmark uses the earlier of window and 14 days', () => {
  const requested = manual({ merchant: 'Temu', step: 'requested', at: '2026-12-20T06:45:00Z' })
  const order = line({ merchant: 'Temu', deadline: '2027-01-31' })
  assert.deepEqual(first(order, requested).reminder, { kind: 'ship', date: '2027-01-02', due: true })
  assert.equal(lifecycle([order, requested], today, 'America/New_York').items[0].shipBy, '2027-01-03')
  assert.equal(first({ ...order, deadline: today }, requested).shipBy, today)
  const sent = first(order, requested, manual({ merchant: 'Temu', step: 'sent' }))
  assert.deepEqual(sent.reminder, { kind: 'refund', date: '2027-01-07', due: false })
  assert.equal(sent.refundBy, undefined)
  const overdue = first(receipt, manual({ step: 'requested', shipBy: '2026-12-30' }))
  assert.equal(overdue.reminder?.due, true)
  assert.match(overdue.reason, /passed/)
})

test('issuing a refund never marks money received, partial credit keeps the follow-up active', () => {
  const issued = notice({ step: 'issued', refundBy: '2026-12-30', refundCents: 1500 })
  const issuedItem = first(receipt, issued, notice({ step: 'received' }))
  assert.equal(issuedItem.step, 'issued')
  assert.equal(issuedItem.status, 'returning')
  assert.deepEqual(issuedItem.reminder, { kind: 'refund', date: '2026-12-30', due: true })
  const credited = manual({ step: 'received', refundCents: 1500 })
  const partial = first(receipt, issued, credited)
  assert.equal(partial.status, 'returning')
  assert.match(partial.reason, /Partial/)
  assert.equal(partial.reminder?.due, true)
  const closed = first(receipt, issued, credited, manual({ refundCents: 2000 }))
  assert.equal(closed.status, 'refunded')
  assert.equal(closed.refundCents, 2000)
  assert.equal(closed.reminder, undefined)
})

test('owner can correct progress, later valid events advance it but late notices cannot regress it', () => {
  const issued = notice({ step: 'issued', at: '2026-12-20T11:00:00Z', refundBy: '2026-12-29' })
  const corrected = manual({ step: 'sent', at: '2026-12-21T11:00:00Z' })
  const late = notice({ step: 'requested', at: '2026-12-23T10:00:00Z' })
  const current = first(receipt, late, corrected, issued)
  assert.equal(current.step, 'sent')
  assert.equal(current.refundBy, undefined)
  assert.equal(current.reminder?.date, '2026-12-28')
  assert.equal(
    first(receipt, corrected, issued, late, { ...issued, at: '2026-12-24T12:00:00Z' }).step,
    'issued',
  )
})

test('fresh carrier events replace earlier manual estimates and never undo confirmed delivery', () => {
  const initial = manual({
    eta: '2026-12-28',
    tracking: 'ABC123',
    shipping: 'shipped',
    at: '2026-12-18T10:00:00Z',
  })
  const carrier = notice({
    source: 'carrier',
    tracking: 'ABC123',
    eta: '2026-12-22',
    shipping: 'in_transit',
    at: '2026-12-19T12:00:00Z',
  })
  assert.equal(first(receipt, carrier, initial).eta, '2026-12-22')
  assert.equal(
    first(receipt, carrier, initial, { ...carrier, eta: undefined, at: '2026-12-20T11:00:00Z' }).eta,
    undefined,
  )
  const revised = manual({ eta: '2026-12-23', at: '2026-12-20T17:00:00Z' })
  assert.equal(first(receipt, carrier, initial, revised).eta, '2026-12-23')
  const delivered = first(receipt, carrier, initial, revised, {
    ...carrier,
    delivered: '2026-12-23',
    shipping: 'delivered',
    at: '2026-12-23T23:00:00Z',
  })
  assert.equal(delivered.eta, undefined)
  assert.equal(delivered.deadline, '2027-01-06')
})

test('advance credit leaves the ship-by reminder active until sent and does not invent dates from uploads', () => {
  const early = manual({ step: 'requested', merchant: 'Temu', at: '2026-12-24T14:00:00Z' })
  const email = { ...early, source: 'text' as const }
  assert.equal(first(email).shipBy, undefined)
  const issued = notice({ merchant: 'Temu', step: 'issued', at: '2026-12-25T12:00:00Z' })
  const credited = manual({ merchant: 'Temu', step: 'received', at: '2026-12-26T10:00:00Z' })
  assert.equal(first(early, issued).reminder?.kind, 'ship')
  assert.equal(first(early, issued, credited).reminder?.kind, 'ship')
  const done = first(early, issued, credited, manual({ merchant: 'Temu', step: 'sent' }))
  assert.equal(done.reminder, undefined)
  assert.equal(done.status, 'refunded')
})

test('unrelated parcel numbers never attach refund or deadline evidence to the sole visible order line', () => {
  const only = manual({ tracking: 'TRACK0123' })
  const other = notice({ tracking: 'TRACK0000', step: 'issued', refundCents: 3000, deadline: '2027-01-31' })
  const {
    items: [item],
    unmatched,
  } = lifecycle([only, other], today)
  assert.equal(item.step, undefined)
  assert.equal(item.deadline, undefined)
  assert.equal(item.tracking, 'TRACK0123')
  assert.equal(unmatched, 1)
})

test('recycled numbers across carriers require exact carrier and preserve matched fact references', () => {
  const ups = line({ tracking: 'ABC123', carrier: 'UPS' })
  const usps = line({ tracking: 'ABC123', carrier: 'USPS', item: 'Camera' })
  const delivered = notice({ tracking: 'ABC123', carrier: 'UPS', source: 'carrier', delivered: '2026-12-21' })
  const ambiguous = notice({ tracking: 'ABC123', delivered: '2026-12-22' })
  const { items, unmatched } = lifecycle([ups, usps, delivered, ambiguous], today)
  assert.equal(unmatched, 1)
  assert.equal(items.find((i) => i.carrier === 'UPS')?.delivered, delivered.delivered)
  assert.equal(items.find((i) => i.carrier === 'USPS')?.delivered, undefined)
  const assigned = new Set(items.flatMap((i) => i.evidence))
  assert.deepEqual(
    [ups, usps, delivered, ambiguous].filter((f) => !assigned.has(f)),
    [ambiguous],
  )
})

test('an ambiguous same-name shipment cannot close a refund or attach a bare delivery', () => {
  const firstParcel = line({ tracking: 'ABC123', cents: 2000 })
  const secondParcel = line({ tracking: 'XYZ789', step: 'issued', refundCents: 2000 })
  const delivery = notice({ delivered: '2026-12-29' })
  const {
    items: [item],
    unmatched,
  } = lifecycle([firstParcel, secondParcel, delivery], today)
  assert.equal(item.status, 'review')
  assert.equal(item.step, undefined)
  assert.equal(item.delivered, undefined)
  assert.equal(unmatched, 1)
  const corrected = first(firstParcel, secondParcel, manual({ tracking: 'ABC123' }))
  assert.equal(corrected.step, undefined)
  assert.equal(corrected.tracking, 'ABC123')
  const changedCarrier = first(line({ carrier: 'UPS', step: 'issued' }), manual({ carrier: 'USPS' }))
  assert.equal(changedCarrier.step, undefined)
})
