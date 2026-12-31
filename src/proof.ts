import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Document } from './returns.ts'

export function digest(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

export type Claim = {
  store: string
  order: string
  delivered: string
  storeQuote: string
  deliveryQuote: string
}

// Only accept an explicit affirmative delivery statement. Quotes must be whole
// original lines, and must independently support the fields proposed by Codex.
export function verify(text: string, claim: Claim) {
  const lines = text.split(/\r?\n/)
  const { store, order, delivered, storeQuote, deliveryQuote } = claim
  if (
    !lines.includes(storeQuote) ||
    !lines.includes(deliveryQuote) ||
    !/^[A-Za-z][A-Za-z 0-9-]{0,48}$/.test(store) ||
    !/^[A-Za-z0-9-]{1,48}$/.test(order) ||
    !/^\d{4}-\d\d-\d\d$/.test(delivered) ||
    new Date(delivered + 'T00:00Z').toISOString().slice(0, 10) !== delivered ||
    ![
      store + ' delivery confirmation',
      store + ' — proof of delivery',
      'Delivery confirmation from ' + store,
    ].includes(storeQuote) ||
    ![
      'Your order ' + order + ' was delivered on ' + delivered + '.',
      'Order ' + order + ' arrived on ' + delivered + '.',
      'Delivered order ' + order + ' on ' + delivered + '.',
    ].includes(deliveryQuote) ||
    lines.some((l) => ![storeQuote, deliveryQuote, 'Thanks for shopping with us.', ''].includes(l))
  )
    throw Error('Unverified delivery claim')
  return 'Delivery | ' + store + ' | ' + order + '\nDelivered: ' + delivered
}

export type ProofCache = Record<string, Claim>
export function bundledProof(): ProofCache {
  return JSON.parse(readFileSync(new URL('../fixtures/prose/verified.json', import.meta.url), 'utf8'))
}

export function normalize(doc: Document, cache: ProofCache) {
  const claim = cache[digest(doc.text)]
  return claim ? { id: doc.id, text: verify(doc.text, claim) } : doc
}
