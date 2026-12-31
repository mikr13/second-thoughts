import { createHash } from 'node:crypto'

export type Document = { id: string; text: string }
type Evidence = {
  id: string
  kind: 'Receipt' | 'Policy' | 'Delivery'
  lines: { number: number; text: string }[]
}
export type Card = {
  id: string
  item: string
  order: string
  store: string
  cents: number
  status: 'today' | 'open' | 'expired' | 'excluded' | 'review'
  reason: string
  explanation: string
  deadline?: string
  purchased: string
  delivered?: string
  evidence: Evidence[]
}

// Dates are store-local calendar labels. Never add milliseconds in the host timezone.
function shift(date: string, days = 0) {
  const d = new Date(date + 'T00:00:00Z')
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(d.getTime()) ||
    d.toISOString().slice(0, 10) !== date
  )
    throw Error('Invalid calendar date')
  d.setUTCDate(d.getUTCDate() + days)
  if (d.getUTCFullYear() > 9999) throw Error('Date out of range')
  return d.toISOString().slice(0, 10)
}

const formatter = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', dateStyle: 'medium' })
function readable(date: string) {
  return formatter.format(new Date(date + 'T00:00:00Z'))
}

const name = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} &'’().,+/\-]{0,95}$/u

// Strict canonical format for fixture files and verified extraction results.
// Retain the source lines with each fact so the UI can show exactly what was used.
export function parse(doc: Document) {
  const invalid = () => Error('Unsupported document')
  const content = doc.text.split(/\r?\n/).map((text, i) => ({ number: i + 1, text }))
  const first = content.findIndex((line) => line.text.trim())
  const last = content.findLastIndex((line) => line.text.trim())
  if (first < 0 || !doc.id) throw invalid()
  const source = content.slice(first, last + 1)
  const [header, ...lines] = source.map((line) => line.text)
  const [kind, store, order, ...extra] = header.split(' | ')
  if (kind !== 'Receipt' && kind !== 'Policy' && kind !== 'Delivery') throw invalid()
  if (!store || !name.test(store) || store !== store.trim() || extra.length) throw invalid()
  if (kind === 'Policy' ? order !== undefined : !order || !/^[\w-]{1,64}$/.test(order)) throw invalid()

  const evidence: Evidence = { id: doc.id, kind, lines: source }
  const key = JSON.stringify([store, order])
  if (kind === 'Receipt') {
    const m = /^Item: (.+)\nPaid: USD (\d{1,7})\.(\d\d)\nPurchased: ([\d-]+)\nSale: (standard|final)$/.exec(
      lines.join('\n'),
    )
    if (!m || !name.test(m[1]) || m[1] !== m[1].trim()) throw invalid()
    return {
      kind,
      store,
      order,
      key,
      evidence,
      item: m[1],
      cents: Number(m[2]) * 100 + Number(m[3]),
      purchased: shift(m[4]),
      final: m[5] === 'final',
    } as const
  }
  if (kind === 'Delivery') {
    const m = /^Delivered: ([\d-]+)$/.exec(lines.join('\n'))
    if (!m) throw invalid()
    return { kind, store, order, key, evidence, delivered: shift(m[1]) } as const
  }

  const rule =
    /^Request within (\d{1,3}) calendar days after (purchase|delivery), starting at day zero\.$/.exec(
      lines[0],
    )
  if (!rule) throw invalid()
  const clauses = lines.slice(1)
  const holiday =
    /^Holiday override: purchases from ([\d-]+) through ([\d-]+) may be returned through ([\d-]+)\.$/.exec(
      clauses[0],
    )
  if (holiday) clauses.shift()
  const excludes = clauses[0] === 'Final sale items are excluded, including during holidays.'
  if (excludes) clauses.shift()
  if (clauses.length) throw invalid()
  const window = holiday && { from: shift(holiday[1]), to: shift(holiday[2]), until: shift(holiday[3]) }
  if (window && (window.from > window.to || window.to > window.until)) throw invalid()
  return { kind, store, evidence, days: Number(rule[1]), anchor: rule[2], window, excludes } as const
}

type Fact = ReturnType<typeof parse>
type Receipt = Extract<Fact, { kind: 'Receipt' }>

function decide(r: Receipt, facts: Fact[], today: string): Card {
  const matches = facts.filter((f) => f.kind === 'Receipt' && f.key === r.key)
  const policies = facts.filter((f) => f.kind === 'Policy').filter((p) => p.store === r.store)
  const proofs = facts.filter((f) => f.kind === 'Delivery').filter((d) => d.key === r.key)
  const delivered =
    proofs.length === 1 && proofs[0].delivered >= r.purchased && proofs[0].delivered <= today
      ? proofs[0].delivered
      : undefined
  const base = {
    id: createHash('sha256').update(r.key).digest('hex').slice(0, 24),
    item: r.item,
    order: r.order,
    store: r.store,
    purchased: r.purchased,
    cents: r.cents,
    evidence: [...matches, ...policies, ...proofs].map((f) => f.evidence),
    ...(delivered ? { delivered } : {}),
  }
  function review(reason: string, explanation: string): Card {
    return { ...base, status: 'review', reason, explanation }
  }
  if (matches.length > 1)
    return review(
      'Conflicting receipts',
      'There are different receipts for the same order. Keep the correct receipt and scan again.',
    )
  if (!policies.length)
    return review(
      'Missing store policy',
      `Add the ${r.store} return policy in effect on ${readable(r.purchased)}.`,
    )
  if (policies.length > 1)
    return review(
      'Conflicting policies',
      `Keep the ${r.store} policy that applies to this purchase and scan again.`,
    )
  if (r.purchased > today)
    return review(
      'Future purchase',
      'The purchase date is in the future. Check the receipt date before requesting a return.',
    )

  const policy = policies[0]
  if (r.final) {
    if (!policy.excludes)
      return review(
        'Check final sale terms',
        'The receipt says final sale. Ask the store whether this purchase qualifies for a return.',
      )
    return {
      ...base,
      status: 'excluded',
      reason: 'Final sale',
      explanation: `The receipt marks this item as final sale. ${r.store} excludes final sale items even during the holidays.`,
    }
  }

  let deadline: string, reason: string, explanation: string
  const w = policy.window
  if (w && r.purchased >= w.from && r.purchased <= w.to) {
    deadline = w.until
    reason = 'Holiday extension'
    explanation = `The ${readable(r.purchased)} purchase falls within ${r.store}’s holiday window. The holiday rule replaces the usual ${policy.days}-day period with a deadline of ${readable(deadline)}.`
  } else {
    const byDelivery = policy.anchor === 'delivery'
    if (byDelivery && !proofs.length)
      return review(
        'Missing delivery date',
        `${r.store} counts ${policy.days} days from delivery. Add the delivery confirmation for order ${r.order} to find the last day to request a return.`,
      )
    const start = byDelivery ? delivered : r.purchased
    if (!start)
      return review(
        'Check delivery date',
        proofs.length > 1
          ? 'The confirmations disagree. Check the delivery date and keep the correct confirmation.'
          : 'The delivery date falls before purchase or after today. Check the confirmation against the receipt.',
      )
    deadline = shift(start, policy.days)
    reason = byDelivery ? 'From delivery' : 'From purchase'
    explanation = `${r.store} counts ${policy.anchor} on ${readable(start)} as day zero. The ${policy.days}-day return window ends on ${readable(deadline)}, inclusive.`
  }
  const status = deadline < today ? 'expired' : deadline === today ? 'today' : 'open'
  return { ...base, status, reason, explanation, deadline }
}

const ranks = ['today', 'open', 'review', 'expired', 'excluded']
function actionable(card: Card) {
  return card.status === 'today' || card.status === 'open'
}

export function scan(files: Document[], today: string) {
  shift(today)
  const distinct = new Map<string, Fact>()
  for (const doc of files) {
    const fact = parse(doc)
    const content = fact.evidence.lines.map((line) => line.text).join('\n')
    if (!distinct.has(content)) distinct.set(content, fact)
  }
  const facts = [...distinct.values()]
  const receipts = facts.filter((f) => f.kind === 'Receipt')
  const orders = new Map(receipts.map((r) => [r.key, r]))
  const cards = Array.from(orders.values(), (r) => decide(r, facts, today))
  cards.sort(
    (a, b) =>
      ranks.indexOf(a.status) - ranks.indexOf(b.status) ||
      (a.deadline ?? '').localeCompare(b.deadline ?? '') ||
      a.id.localeCompare(b.id),
  )
  const actionableCents = cards.filter(actionable).reduce((sum, c) => sum + c.cents, 0)
  return { today, cards, actionableCents }
}

// The server supplies a freshly evaluated card and checks scan freshness first.
export function draft(card: Card): string {
  if (!actionable(card) || !card.deadline) throw Error('Return is not actionable')
  const delivery = card.delivered ? ` The order arrived on ${readable(card.delivered)}.` : ''
  return [
    `Subject: Return request for order ${card.order}`,
    `Hello ${card.store} team,`,
    `I’d like to return the ${card.item} from order ${card.order}, placed on ${readable(card.purchased)}.${delivery}`,
    'Could you confirm whether the item qualifies and send the return instructions, including any shipping costs and the deadline for sending it back?',
    'Thank you!',
  ].join('\n\n')
}
