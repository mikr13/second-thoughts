import { createHash } from 'node:crypto'
import type { Fact, Purchase, Step } from './purchases.ts'

const normalize = (value: string) => value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
const carrierKey = (name: string) => normalize(name).replace(/[ ._-]/g, '')
const orderKey = (fact: Pick<Fact, 'merchant' | 'order'>) =>
  JSON.stringify([fact.merchant, normalize(fact.order)])
export function purchaseId(fact: Pick<Fact, 'merchant' | 'order' | 'item'>) {
  if (!fact.item?.trim()) throw Error('A purchase needs an item name.')
  return createHash('sha256')
    .update(JSON.stringify([orderKey(fact), normalize(fact.item)]))
    .digest('hex')
    .slice(0, 24)
}

function validDate(day?: string): day is string {
  if (!day || !/^\d{4}-\d\d-\d\d$/.test(day)) return false
  const d = new Date(day)
  return Number.isFinite(d.getTime()) && d.toISOString().startsWith(day)
}

function plus(day: string, count: number) {
  const d = new Date(day)
  d.setUTCDate(d.getUTCDate() + count)
  return d.toISOString().slice(0, 10)
}

function stamp(fact: Fact) {
  return Date.parse(fact.at ?? '') || 0
}

// A new merchant notice doesn't silently replace an explicit owner correction.
function field<K extends keyof Fact>(facts: Fact[], key: K) {
  const explicit = facts.findLast((f) => f.source === 'manual' && f[key] !== undefined)
  return (explicit ?? facts.findLast((f) => f[key] !== undefined))?.[key]
}

function conflict(facts: Fact[], key: keyof Fact) {
  if (facts.some((f) => f.source === 'manual' && f[key] !== undefined)) return false
  return new Set(facts.map((f) => f[key]).filter((v) => v !== undefined)).size > 1
}

function policyHint(item: Purchase) {
  switch (item.merchant) {
    case 'Amazon':
      if (item.purchased && item.purchased >= '2026-11-01' && item.purchased <= '2026-12-31')
        return 'Holiday dates vary for Apple and other exceptions. Check the item in Your Orders.'
      return 'Look up this item’s return date in Your Orders.'
    case 'eBay':
      return 'Check the seller’s return terms on this listing in Purchase history.'
    case 'Walmart':
      return 'Check Purchase History for the item date. Marketplace and electronics rules vary.'
    case 'Temu':
      return 'Check the purchase window in Your Orders. Electronics can have 45, 60 or 90 days.'
  }
}

function deadline(item: Purchase, facts: Fact[]) {
  if (conflict(facts, 'deadline')) return 'Return dates disagree. Check the item’s last day.'
  const exact = field(facts, 'deadline')
  if (exact !== undefined) {
    if (!validDate(exact) || (item.purchased && exact < item.purchased))
      return 'Check the return date against the receipt.'
    item.deadline = exact
    return 'Last return date for this item.'
  }
  const windows = facts.filter((f) => f.days !== undefined || f.anchor !== undefined)
  const manual = windows.findLast((f) => f.source === 'manual')
  if (!manual && (conflict(windows, 'days') || conflict(windows, 'anchor')))
    return 'Return windows disagree. Check the item’s last day.'
  const rule = manual ?? windows.at(-1)
  if (!rule) return policyHint(item)
  const { days, anchor } = rule
  if (!days || !Number.isInteger(days) || days < 1 || days > 3650 || !anchor)
    return 'Check the length and starting date of this return window.'
  const start = anchor === 'delivery' ? item.delivered : item.purchased
  if (!start)
    return anchor === 'delivery'
      ? 'Waiting for a confirmed delivery date.'
      : 'Add the purchase date from the receipt.'
  item.deadline = plus(start, days)
  return days + (days === 1 ? ' day' : ' days') + ' after ' + anchor + '.'
}

function followReturn(item: Purchase, facts: Fact[], today: string, clock: Intl.DateTimeFormat) {
  const steps: Step[] = ['requested', 'sent', 'issued', 'received']
  // Merchant events can arrive out of order. An explicit owner correction can
  // reset progress and starts a fresh sequence for dates and credit amounts.
  let rank = -1
  let start = 0
  let needsShipping = false
  for (const [index, event] of facts.entries()) {
    // Stores may issue advance credit before the return is sent.
    if (event.shipBy || (item.merchant === 'Temu' && event.step === 'requested')) needsShipping = true
    if (!event.step || (event.step === 'received' && event.source !== 'manual')) continue
    const next = steps.indexOf(event.step)
    if (event.source === 'manual' && next < rank && !(event.step === 'sent' && needsShipping)) {
      rank = next
      start = index
    } else rank = Math.max(rank, next)
    if (event.step === 'sent') needsShipping = false
  }
  const step = steps[rank]
  if (!step) return false
  facts = facts.slice(start)
  item.step = step
  item.status = 'returning'
  const dayOf = (stage: Step) => {
    const f = facts.find(
      (e) => e.step === stage && stamp(e) > 0 && (stage !== 'received' || e.source === 'manual'),
    )
    // A pasted return message might have been imported long after the request.
    if (stage === 'requested' && f?.source !== 'manual') return
    if (f) return clock.format(new Date(stamp(f)))
  }
  const shipBy = field(facts, 'shipBy')
  if (validDate(shipBy)) item.shipBy = shipBy
  const requested = dayOf('requested')
  // Temu US requires postmark within 14 days and before the item window closes.
  if (item.merchant === 'Temu' && requested && !item.shipBy) {
    const limit = plus(requested, 14)
    item.shipBy = item.deadline && item.deadline < limit ? item.deadline : limit
  }
  const amount = field(facts, 'refundCents')
  if (amount !== undefined && Number.isSafeInteger(amount) && amount >= 0) item.refundCents = amount
  const partial = item.refundCents !== undefined && item.cents !== undefined && item.refundCents < item.cents
  const promised = field(facts, 'refundBy')
  if (validDate(promised)) item.refundBy = promised
  if (step === 'requested' || (item.shipBy && !facts.some((f) => f.step === 'sent'))) {
    item.reason = item.shipBy
      ? item.shipBy < today
        ? 'Ship-by date passed. Check with the store.'
        : step === 'requested'
          ? 'Send the return by this date.'
          : 'Check the return label. An early refund may still require shipment.'
      : 'Check the return label for the ship-by date.'
    if (item.shipBy) item.reminder = { kind: 'ship', date: item.shipBy, due: item.shipBy <= plus(today, 3) }
    return true
  }
  if (step === 'received' && !partial) {
    item.status = 'refunded'
    item.reason = 'You confirmed the refund arrived.'
    return true
  }
  const since = dayOf(step)
  // The fallback is a personal check-in, never presented as the store's promise.
  const check = item.refundBy ?? (since && plus(since, 7))
  if (check) item.reminder = { kind: 'refund', date: check, due: check <= today }
  if (partial)
    item.reason =
      step === 'received'
        ? 'Partial refund received. Check the balance.'
        : 'Partial refund. Check the balance.'
  else if (item.refundBy && item.refundBy < today)
    item.reason = 'The expected refund date passed. Check your payment method.'
  else
    item.reason =
      step === 'issued'
        ? 'Refund issued. Confirm when the credit arrives.'
        : 'Return sent. Waiting for the store to issue a refund.'
  return true
}

function decide(id: string, facts: Fact[], today: string, clock: Intl.DateTimeFormat) {
  facts.sort((a, b) => stamp(a) - stamp(b))
  const receipt = facts.find((f) => f.item)!
  const item: Purchase = {
    id,
    merchant: receipt.merchant,
    order: receipt.order,
    item: receipt.item!,
    shipping: 'ordered',
    status: 'review',
    reason: '',
    evidence: facts,
  }
  const cents = field(facts, 'cents')
  if (cents !== undefined && Number.isSafeInteger(cents) && cents >= 0 && !conflict(facts, 'cents'))
    item.cents = cents
  const purchased = field(facts, 'purchased')
  let issue: string | undefined
  if (
    conflict(facts, 'purchased') ||
    (purchased !== undefined && (!validDate(purchased) || purchased > today))
  )
    issue = 'Check the purchase date on the receipt.'
  else if (purchased) item.purchased = purchased

  const tracking = field(facts, 'tracking')
  const candidates = facts.filter((f) => !f.tracking || f.tracking === tracking)
  const corrected = candidates.findLast((f) => f.source === 'manual' && f.carrier)?.carrier
  const parcel = corrected
    ? candidates.filter((f) => !f.carrier || carrierKey(f.carrier) === carrierKey(corrected))
    : candidates
  const carrier = field(parcel, 'carrier')
  const labels = new Set(parcel.flatMap((f) => (f.carrier ? [carrierKey(f.carrier)] : [])))
  if (conflict(facts, 'tracking') || labels.size > 1) {
    item.reason = 'Several shipments match this item. Confirm its tracking number and carrier.'
    return item
  }
  if (tracking) item.tracking = tracking
  if (carrier) item.carrier = carrier
  const latest = parcel.findLast((f) => f.shipping !== undefined && f.shipping !== 'ordered')
  const delivered = field(parcel, 'delivered')
  if (
    conflict(parcel, 'delivered') ||
    (delivered !== undefined &&
      (!validDate(delivered) || delivered > today || (item.purchased && delivered < item.purchased)))
  ) {
    issue = 'Check the confirmed delivery date for this item.'
    item.shipping = 'exception'
  } else if (delivered) {
    item.delivered = delivered
    item.shipping = 'delivered'
    const observed = parcel.findLast(
      (f) => f.delivered === delivered && f.deliveredAt && Number.isFinite(Date.parse(f.deliveredAt)),
    )
    if (observed) item.deliveredAt = observed.deliveredAt
  } else {
    item.shipping = latest?.shipping ?? (tracking ? 'shipped' : 'ordered')
    // Estimates evolve. The most recent update wins, even if an old ETA
    // was manually entered. A carrier update can also withdraw its estimate.
    const eta = parcel.findLast((f) => f.source === 'carrier' || f.eta !== undefined)?.eta
    if (validDate(eta) && item.shipping !== 'exception' && item.shipping !== 'delivered') item.eta = eta
  }

  item.reason = issue ?? deadline(item, parcel)
  if (followReturn(item, parcel, today, clock)) return item
  if (issue) return item
  if (conflict(parcel, 'finalSale') || (field(parcel, 'finalSale') && item.deadline)) {
    delete item.deadline
    item.reason = 'Return eligibility conflicts with the sale terms. Check this item.'
  } else if (field(parcel, 'finalSale')) {
    item.status = 'excluded'
    item.reason = 'Marked final sale for change-of-mind returns.'
  } else if (item.deadline) {
    item.status = item.deadline < today ? 'expired' : item.deadline === today ? 'today' : 'open'
    if (item.status !== 'expired')
      item.reminder = {
        date: item.deadline,
        kind: 'return',
        due: item.deadline <= plus(today, 3),
      }
  }
  return item
}

type Order = { lines: Map<string, Fact[]>; notices: Fact[] }

function attachNotices(order: Order) {
  const lines = [...order.lines.values()]
  let unmatched = 0
  // A known code is a constraint, even on a one-line order. An unrelated
  // shipment must not change an item's deadline or record a refund for it.
  const shipments = new Map<string, { line: Fact[]; carrier?: string }[]>()
  const codes = new Set(
    order.notices.flatMap((f) => (f.source !== 'carrier' && f.tracking ? [f.tracking] : [])),
  )
  for (const line of lines) {
    line.sort((a, b) => stamp(a) - stamp(b))
    for (const f of line) if (f.tracking) codes.add(f.tracking)
    if (conflict(line, 'tracking')) continue
    const code =
      field(line, 'tracking') ?? (lines.length === 1 && codes.size === 1 ? [...codes][0] : undefined)
    if (!code) continue
    const carrier = field(
      line.filter((f) => !f.tracking || f.tracking === code),
      'carrier',
    )
    const matches = shipments.get(code) ?? []
    matches.push({ line, carrier: carrier && carrierKey(carrier) })
    shipments.set(code, matches)
  }
  for (const notice of order.notices) {
    let targets: Fact[][] = []
    if (notice.tracking) {
      const matches = shipments.get(notice.tracking) ?? []
      const carriers = new Set(matches.map((m) => m.carrier).filter(Boolean))
      const sender = notice.carrier && carrierKey(notice.carrier)
      // Reused numbers across carriers must not link unrelated shipments.
      if (!carriers.size || (carriers.size === 1 && (!sender || carriers.has(sender))))
        targets = matches.map((m) => m.line)
      else if (sender) targets = matches.filter((m) => m.carrier === sender).map((m) => m.line)
    } else if (lines.length === 1 && codes.size <= 1 && notice.source !== 'carrier') {
      targets = lines
    }
    const itemSpecific =
      notice.cents !== undefined ||
      notice.deadline ||
      notice.days !== undefined ||
      notice.step ||
      notice.refundCents !== undefined ||
      notice.finalSale !== undefined ||
      notice.shipBy ||
      notice.refundBy
    if (!targets.length || (targets.length > 1 && itemSpecific)) unmatched++
    else for (const target of targets) target.push(notice)
  }
  return unmatched
}

export function lifecycle(facts: Fact[], today: string, timezone = 'America/Los_Angeles') {
  if (!validDate(today)) throw Error('Invalid date')
  const clock = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone })
  const orders = new Map<string, Order>()
  for (const fact of facts) {
    const key = orderKey(fact)
    const order: Order = orders.get(key) ?? { lines: new Map(), notices: [] }
    orders.set(key, order)
    if (fact.item?.trim()) {
      const id = purchaseId(fact)
      const line = order.lines.get(id) ?? []
      line.push(fact)
      order.lines.set(id, line)
    } else order.notices.push(fact)
  }
  const items: Purchase[] = []
  let unmatched = 0
  for (const order of orders.values()) {
    unmatched += attachNotices(order)
    for (const [id, line] of order.lines) items.push(decide(id, line, today, clock))
  }
  items.sort(
    (a, b) =>
      Number(!!b.reminder?.due) - Number(!!a.reminder?.due) ||
      (a.reminder?.date ?? '9999-12-31').localeCompare(b.reminder?.date ?? '9999-12-31') ||
      a.id.localeCompare(b.id),
  )
  return { items, unmatched }
}
