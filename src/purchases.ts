// Shared wire contract. All amounts are USD cents. Calendar dates are YYYY-MM-DD.
export const merchants = ['Amazon', 'Walmart', 'eBay', 'Temu'] as const
export type Merchant = (typeof merchants)[number]
export type Source = 'gmail' | 'text' | 'pdf' | 'image' | 'manual' | 'carrier' | 'sample'
export type Shipping = 'ordered' | 'shipped' | 'in_transit' | 'out_for_delivery' | 'delivered' | 'exception'
export type Step = 'requested' | 'sent' | 'issued' | 'received'
export type Fact = {
  merchant: Merchant
  order: string
  item?: string // absent for an order-wide notice
  cents?: number
  purchased?: string
  tracking?: string
  carrier?: string
  shipping?: Shipping
  eta?: string
  delivered?: string
  deliveredAt?: string // ISO timestamp only if observed
  deadline?: string // explicit last return date
  days?: number
  anchor?: 'purchase' | 'delivery'
  finalSale?: boolean
  step?: Step
  refundCents?: number
  refundBy?: string
  shipBy?: string
  source: Source
  quote: string // short relevant excerpt, no raw mail
  at?: string // observed timestamp, ISO
}
export type Purchase = {
  id: string
  merchant: Merchant
  order: string
  item: string
  cents?: number
  purchased?: string
  tracking?: string
  carrier?: string
  shipping: Shipping
  eta?: string
  delivered?: string
  deliveredAt?: string
  deadline?: string
  status: 'open' | 'today' | 'review' | 'expired' | 'excluded' | 'returning' | 'refunded'
  reason: string
  step?: Step
  refundCents?: number
  refundBy?: string
  shipBy?: string
  reminder?: { date: string; kind: 'return' | 'ship' | 'refund'; due: boolean }
  evidence: Fact[]
}
export type Workspace = {
  timezone: string
  today: string
  sample: boolean
  revision: string
  items: Purchase[]
  gmail: boolean
  tracking: boolean
  lastSync?: string
  moreMail?: boolean
  message?: string
  unmatched: number
  pending?: Fact[]
}
export type Action =
  | { action: 'import'; text: string; source: 'text' | 'pdf' | 'image' }
  | { action: 'add'; fact: Partial<Fact> }
  | { action: 'update'; id: string; fact: Partial<Fact> }
  | { action: 'remove'; id: string }
  | { action: 'gmail' }
  | { action: 'dismiss'; index: number }
  | { action: 'track'; id: string }
  | { action: 'reset' } // samples only
