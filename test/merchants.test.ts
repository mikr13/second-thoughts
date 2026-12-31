import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseMerchant, senderDomain } from '../src/merchants.ts'
import { lifecycle } from '../src/lifecycle.ts'

const sample = (name: string) =>
  readFileSync(new URL('../fixtures/orders/' + name + '.txt', import.meta.url), 'utf8')

test('Split Amazon order retains each price, carrier and rule. ETA does not start the clock.', () => {
  const lines = parseMerchant({ text: sample('amazon'), source: 'pdf' })
  assert.equal(lines.length, 2)
  const [throwItem, lamp] = lines
  assert.equal(throwItem.cents, 4800)
  assert.equal(throwItem.deadline, '2027-01-31')
  assert.equal(throwItem.tracking, 'TBA000000000111')
  assert.equal(throwItem.carrier, 'Amazon Logistics')
  assert.equal(throwItem.source, 'pdf')
  assert.equal(lamp.cents, 6295)
  assert.equal(lamp.purchased, '2026-12-12')
  assert.equal(lamp.eta, '2026-12-22')
  assert.equal(lamp.days, 30)
  assert.equal(lamp.anchor, 'delivery')
  assert.equal(lamp.carrier, 'UPS')
  assert.equal(lamp.delivered, undefined)
  const before = lifecycle(lines, '2026-12-31')
  assert.equal(before.items.find((p) => p.item === lamp.item)?.status, 'review')
  const delivered = parseMerchant({
    from: 'Amazon <shipment-tracking@amazon.com>',
    source: 'gmail',
    subject: 'Your order #114-0027000-0062000 was delivered',
    text: 'Tracking number: 1Z999AA10123456784\nDelivered: 2026-12-23T13:30:00-08:00',
  })
  assert.equal(delivered[0].deliveredAt, '2026-12-23T13:30:00-08:00')
  const after = lifecycle([...lines, ...delivered], '2026-12-31')
  assert.equal(after.items.find((p) => p.item === lamp.item)?.deadline, '2027-01-22')
  assert.equal(after.items.find((p) => p.item === throwItem.item)?.delivered, undefined)
})

test('eBay, Walmart and Temu examples use separate order numbers and date evidence', () => {
  const [ebay] = parseMerchant({ text: sample('ebay') })
  assert.equal(ebay.order, '03-06891-00241')
  assert.equal(ebay.item, 'Film camera strap')
  assert.equal(ebay.cents, 2995)
  assert.equal(ebay.days, 14)
  assert.equal(ebay.shipping, 'shipped')
  assert.equal(ebay.delivered, undefined)
  const [temu] = parseMerchant({ text: sample('temu') })
  assert.equal(temu.order, 'PO-211-123456789012345')
  assert.equal(temu.anchor, 'purchase')
  assert.equal(temu.days, 90)
  const [walmart] = parseMerchant({ text: sample('walmart'), source: 'image' })
  assert.equal(walmart.order, '2000123-12345678')
  assert.equal(walmart.delivered, '2026-12-19')
  assert.equal(walmart.deliveredAt, undefined)
  assert.equal(walmart.deadline, '2027-01-17')
  assert.equal(walmart.source, 'image')
})

test('HTML cells and Google Order / ParcelDelivery markup produce bounded evidence', () => {
  const from = 'walmart@help.walmart.com'
  const [item] = parseMerchant({
    text: '',
    from,
    html: '<!-- <p>Delivered: 2026-12-19</p> --><p>Order #2000123-12345678</p><script>Price: $3</script><style>bob</style><table><tr><td>Item:</td><td>Salt &amp; pepper set</td><td>Price</td><td>&#36;1,249.01</td></tr></table><img src="https://example.org/private">',
  })
  assert.equal(item.item, 'Salt & pepper set')
  assert.equal(item.cents, 124901)
  assert.equal(item.delivered, undefined)
  assert.doesNotMatch(item.quote, /script|bob|private|example/)
  const order = {
    '@type': 'Order',
    orderNumber: '2000123-12345678',
    orderDate: '2026-12-11',
    merchant: { name: 'Walmart' },
    priceCurrency: 'USD',
    acceptedOffer: { itemOffered: { name: 'Green vase' }, price: '84.12' },
  }
  function markup(data: unknown) {
    return '<script type="application/ld+json">' + JSON.stringify(data) + '</script>'
  }
  const [purchase] = parseMerchant({
    text: '',
    from,
    html: markup(order) + '<p>Return by December 30, 2026</p>',
  })
  assert.equal(purchase.item, 'Green vase')
  assert.equal(purchase.cents, 8412)
  assert.equal(purchase.purchased, '2026-12-11')
  assert.equal(purchase.deadline, '2026-12-30')
  const parcel = {
    '@type': 'ParcelDelivery',
    partOfOrder: order,
    trackingNumber: '9400001111142',
    carrier: { name: 'USPS' },
    itemShipped: { name: 'Green vase' },
    expectedArrivalUntil: '2026-12-14T20:00:00-05:00',
    deliveryAddress: { addressCountry: 'US', streetAddress: 'private street' },
  }
  const [shipped] = parseMerchant({ text: '', from, html: markup(parcel) })
  assert.equal(shipped.eta, '2026-12-14')
  assert.equal(shipped.delivered, undefined)
  assert.equal(shipped.tracking, '9400001111142')
  assert.doesNotMatch(JSON.stringify(shipped), /private/)
  assert.deepEqual(
    parseMerchant({ text: '', from, html: markup({ ...parcel, deliveryAddress: { addressCountry: 'CA' } }) }),
    [],
  )
  assert.deepEqual(parseMerchant({ text: '', from, html: markup({ ...order, priceCurrency: 'CAD' }) }), [])
})

test('Return and refund updates cannot mark money received', () => {
  const parse = (body: string) => parseMerchant({ text: 'Temu\nOrder ID PO-211-123456789012345\n' + body })[0]
  const req = parse('Return requested\nShip back by: Jan 2, 2027')
  assert.equal(req.step, 'requested')
  assert.equal(req.shipBy, '2027-01-02')
  assert.equal(parse('Return shipped').step, 'sent')
  const issued = parse('Refund issued: $13.99\nRefund expected by January 8, 2027')
  assert.equal(issued.step, 'issued')
  assert.equal(issued.refundCents, 1399)
  assert.equal(issued.refundBy, '2027-01-08')
  assert.equal(parse('Refund received.'), undefined)
  assert.equal(parse('Not delivered on 2026-12-20.'), undefined)
  assert.equal(parse('Delivered by December 23, 2026'), undefined)
  assert.equal(parse('Estimated delivery: 2026-02-29'), undefined)
  assert.equal(parse('Delivery exception').shipping, 'exception')
  assert.equal(parse('Out for delivery').shipping, 'out_for_delivery')
  assert.equal(parse('Item: Napkins\nFinal sale').finalSale, true)
  assert.equal(parse('Item: Napkins\nReturn within 20 business days of delivery').days, undefined)
})

test('No store guesses, cross-order matches, silent overrides, invalid dates or misleading sender domains', () => {
  const raw = sample('amazon')
  assert.equal(senderDomain('Temu <orders@notify.temuemail.com>'), 'notify.temuemail.com')
  for (const from of [
    'Amazon <a@notamazon.com>',
    'a@amazon.com.invalid',
    'orders@amazon.ca',
    'a@amazon.com,b@example.org',
    'Amazon <a@amazon.com> junk',
  ]) {
    assert.deepEqual(parseMerchant({ text: raw, from }), [])
  }
  assert.deepEqual(parseMerchant({ text: raw, source: 'gmail' }), [])
  assert.deepEqual(parseMerchant({ text: raw + '\nOrder #114-0027000-0062001' }), [])
  assert.deepEqual(parseMerchant({ text: raw + '\nPrice: $400.00' }), [])
  assert.deepEqual(parseMerchant({ text: raw + '\nAmount due: CAD $400.00' }), [])
  assert.deepEqual(parseMerchant({ text: sample('ebay').replace('03-06891-00241', '10-1000-10000') }), [])
  assert.deepEqual(
    parseMerchant({ text: 'Amazon\nOrder #114-0027000-0062000\nSave $25.00\nTotal $35.00' }),
    [],
  )
  assert.equal(
    parseMerchant({
      text: 'Amazon\nOrder #114-0027000-0062000\nItem: Scarf\nDelivered on February 30, 2026',
    })[0].delivered,
    undefined,
  )
})

test('Package notices above a multi-item receipt stay separate until tracking matches an item', () => {
  const notice = 'Tracking ID: 1Z999AA10123456784\nDelivered on Tuesday, December 22, 2026\n'
  const parsed = parseMerchant({ text: notice + sample('amazon') })
  assert.equal(parsed.length, 3)
  const data = lifecycle(parsed, '2026-12-31')
  assert.equal(data.unmatched, 0)
  const lamp = data.items.find((i) => i.item === 'Brass desk lamp')
  assert.equal(lamp?.delivered, '2026-12-22')
  assert.equal(lamp?.deliveredAt, undefined)
  assert.equal(data.items.find((i) => i.item === 'Cotton waffle throw')?.delivered, undefined)
  assert.equal(
    lifecycle(parseMerchant({ text: 'Delivered: 2026-12-22\n' + sample('amazon') }), '2026-12-31').unmatched,
    1,
  )
  const cancelled = 'Amazon\nOrder #114-0027000-0062000\nFinal sale'
  assert.equal(parseMerchant({ text: cancelled })[0].finalSale, true)
})
