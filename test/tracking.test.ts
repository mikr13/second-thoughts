import { strict as assert } from 'node:assert'
import test from 'node:test'
import type { Purchase } from '../src/purchases.ts'
import { track } from '../src/tracking.ts'

const purchase: Purchase = {
  merchant: 'Walmart',
  order: '2000400-00000001',
  id: 'purchase',
  item: 'Notebook',
  cents: 599,
  purchased: '2026-12-17',
  carrier: 'USPS',
  tracking: 'EZ1000000001',
  shipping: 'shipped',
  evidence: [],
  status: 'review',
  reason: 'Need proof',
}

const opts = { apiKey: 'fake-key', test: true, now: new Date('2026-12-30T14:00:00Z') }
const tracker = {
  id: 'trk_abcdef',
  object: 'Tracker',
  mode: 'test',
  carrier: purchase.carrier,
  tracking_code: purchase.tracking,
  status: 'in_transit',
  est_delivery_date: '2026-12-23T00:00:00Z',
  carrier_detail: { est_delivery_date_local: '2026-12-22' },
  public_url: 'https://private.example/',
  signed_by: 'Person',
  tracking_details: [{ status: 'in_transit', datetime: '2026-12-19T12:10:00Z' }],
}
const reply =
  (changes: object): typeof fetch =>
  async () =>
    Response.json({ ...tracker, ...changes })

test('explicit registration sends only the tracking code and carrier, ETAs remain estimates', async () => {
  let count = 0
  const result = await track(purchase, opts, async (input, init) => {
    count++
    assert.equal(String(input), 'https://api.easypost.com/v2/trackers')
    assert.equal(init?.method, 'POST')
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.signal instanceof AbortSignal, true)
    assert.equal(
      new Headers(init?.headers).get('Authorization'),
      'Basic ' + Buffer.from('fake-key:').toString('base64'),
    )
    assert.deepEqual(JSON.parse(String(init?.body)), {
      tracker: { tracking_code: purchase.tracking, carrier: 'USPS' },
    })
    return Response.json(tracker, { status: 201 })
  })
  assert.equal(count, 1)
  assert.equal(result.trackerId, tracker.id)
  assert.equal(result.fact.shipping, 'in_transit')
  assert.equal(result.fact.eta, '2026-12-22')
  assert.equal(result.fact.delivered, undefined)
  assert.equal(result.fact.deliveredAt, undefined)
  assert.doesNotMatch(JSON.stringify(result.fact), /Person|private|trk_|fake-key/)
})

test('retrieve an existing tracker, accept only delivery scans with timestamps', async () => {
  const result = await track(purchase, { ...opts, trackerId: tracker.id }, async (input, init) => {
    assert.equal(String(input), 'https://api.easypost.com/v2/trackers/trk_abcdef')
    assert.equal(init?.method, 'GET')
    assert.equal(init?.body, undefined)
    return Response.json({
      ...tracker,
      status: 'delivered',
      tracking_details: [
        ...tracker.tracking_details,
        { status: 'delivered', datetime: '2026-12-21T23:04:00-05:00' },
      ],
    })
  })
  assert.equal(result.fact.delivered, '2026-12-21')
  assert.equal(result.fact.deliveredAt, '2026-12-21T23:04:00-05:00')
  assert.equal(result.fact.eta, undefined)
  assert.equal(result.fact.source, 'carrier')
  assert.equal(result.fact.item, undefined)
  const { fact } = await track(
    purchase,
    opts,
    reply({
      status: 'delivered',
      tracking_details: [{ status: 'delivered', datetime: '2026-12-22T02:30:00Z' }],
    }),
  )
  assert.equal(fact.delivered, '2026-12-21')
})

test('status changes and delays never substitute for delivery', async () => {
  for (const [status, expected] of [
    ['pre_transit', 'shipped'],
    ['out_for_delivery', 'out_for_delivery'],
    ['available_for_pickup', 'in_transit'],
    ['return_to_sender', 'exception'],
    ['failure', 'exception'],
    ['cancelled', 'exception'],
  ]) {
    const { fact } = await track(purchase, opts, reply({ status, carrier_detail: null }))
    assert.equal(fact.shipping, expected)
    assert.equal(fact.delivered, undefined)
    assert.equal(fact.eta, expected === 'exception' ? undefined : '2026-12-23')
  }
  const { fact } = await track(purchase, opts, reply({ status_detail: 'delayed' }))
  assert.equal(fact.shipping, 'exception')
  assert.equal(fact.eta, undefined)
})

test('reject mismatched tracker, code, carrier, mode, ambiguous and recycled delivery evidence', async () => {
  for (const bad of [
    { id: 'trk_bad' },
    { object: 'Shipment' },
    { carrier: 'UPS' },
    { tracking_code: 'EZ2000000002' },
    { mode: 'production' },
    { status: 'delivered' },
    ...['2026-02-29T12:00:00Z', '2026-12-21T24:00:00Z', '2026-12-17T02:00:00Z', '2027-01-05T11:30:00Z'].map(
      (datetime) => ({
        status: 'delivered',
        tracking_details: [{ status: 'delivered', datetime }],
      }),
    ),
    {
      status: 'delivered',
      tracking_details: [
        { status: 'delivered', datetime: '2026-12-21T10:00:00Z' },
        { status: 'delivered', datetime: '2026-12-22T10:00:00Z' },
      ],
    },
  ])
    await assert.rejects(
      track(purchase, { ...opts, trackerId: tracker.id }, reply(bad)),
      /tracking_(delivery|mismatch)/,
    )
  await assert.rejects(track(purchase, { apiKey: 'fake-key' }, reply({})), /tracking_mismatch/)
})

test('invalid requests fail before network use, provider failures are bounded and sanitized', async () => {
  let calls = 0
  const unexpected = async () => {
    calls++
    return Response.json(tracker)
  }
  for (const bad of [
    { tracking: undefined },
    { tracking: 'TBA12345678' },
    { carrier: 'Amazon Logistics' },
    { carrier: 'a\r\nb' },
    { tracking: 'foo?a=b' },
  ])
    await assert.rejects(track({ ...purchase, ...bad }, opts, unexpected), /tracking_unsupported/)
  await assert.rejects(
    track(purchase, { ...opts, trackerId: 'trk_foo?secret' }, unexpected),
    /tracking_unsupported/,
  )
  assert.equal(calls, 0)
  await assert.rejects(
    track(purchase, opts, async () => new Response('private', { status: 401 })),
    /^Error: tracking_http_401$/,
  )
  await assert.rejects(
    track(purchase, opts, async () => {
      throw Error('private')
    }),
    /^Error: tracking_unavailable$/,
  )
  await assert.rejects(
    track(purchase, opts, async () => new Response('p'.repeat(524289))),
    /tracking_too_large/,
  )
})

test('unknown initial status still preserves the tracker ID without fabricating progress', async () => {
  const { fact, trackerId } = await track(purchase, opts, reply({ status: 'unknown' }))
  assert.equal(trackerId, tracker.id)
  assert.equal(fact.shipping, undefined)
  assert.equal(fact.delivered, undefined)
  assert.equal(fact.eta, undefined)
})
