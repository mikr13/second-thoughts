import { parseMerchant } from './merchants.ts'
import type { Fact } from './purchases.ts'

// Use the import path itself so a broken adapter also breaks its sample test.
// These fictitious order-specific terms are not retailer-wide policies.
const examples = [
  `Amazon
Order #112-0000000-0000001
Order placed: December 18, 2026
Item: Studio headphones
Price: $129.00
Delivered: 2026-12-20
Return by: 2027-01-02`,
  `Amazon
Order #112-0000000-0000001
Order placed: December 18, 2026
Item: USB-C hub
Price: $49.00
Returns within 30 days of delivery
Tracking number: 1Z0000000000000000
Carrier: UPS
Estimated delivery: 2027-01-03`,
  `Walmart
Order #2000123-00000002
Order placed: December 12, 2026
Item: Film camera
Price: $240.00
Delivered: 2026-12-17
Returns within 14 days of delivery`,
  `Temu
Order #PO-123-000000000000003
Order placed: November 29, 2026
Item: Linen apron
Price: $28.00
Delivered: 2026-12-09
Refund issued: $28.00
Refund by: 2027-01-04`,
  `eBay
Order #12-00000-00004
Order placed: December 9, 2026
Item: Rangefinder
Price: $85.00
Delivered: 2026-12-22`,
]
export function samples(): Fact[] {
  return examples.flatMap((text) => parseMerchant({ text, source: 'sample', at: '2026-12-30T15:00:00Z' }))
}
