// Shared wire-level mocks for Node and Chromium. No Node API accepts provider URLs.
import { readFileSync } from 'node:fs'

export function providers() {
  const mail = readFileSync('fixtures/orders/amazon.txt', 'utf8') + '\nDiscard this private note.\n'
  const calls: string[] = []
  let status: 'in_transit' | 'delivered' | 'failure' = 'in_transit'
  let outage = false
  const request: typeof fetch = async (url, init) => {
    const endpoint = new URL(String(url))
    calls.push(init?.method + ' ' + endpoint.pathname)
    if (endpoint.host === 'gmail.googleapis.com' && init?.method === 'GET') {
      if (outage) return new Response('SECRET', { status: 503 })
      const headers = new Headers(init.headers)
      if (headers.get('authorization') !== 'Bearer fake-mail') throw Error('Invalid token')
      if (endpoint.pathname.endsWith('/messages')) return Response.json({ messages: [{ id: 'm1' }] })
      if (endpoint.pathname.endsWith('/messages/m1'))
        return Response.json({
          id: 'm1',
          internalDate: String(Date.parse('2026-12-13T02:00:00Z')),
          payload: {
            mimeType: 'text/plain',
            headers: [
              { name: 'From', value: 'Amazon <auto-confirm@amazon.com>' },
              { name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass header.from=amazon.com' },
              { name: 'Subject', value: 'Your order confirmation' },
            ],
            body: { data: Buffer.from(mail).toString('base64url') },
          },
        })
    }
    if (endpoint.host === 'api.easypost.com') {
      if (outage) return new Response('SECRET', { status: 503 })
      const register = init?.method === 'POST' && endpoint.pathname === '/v2/trackers'
      const retrieve = init?.method === 'GET' && endpoint.pathname === '/v2/trackers/trk_mock'
      if (!register && !retrieve) throw Error('Unexpected tracking request')
      if (retrieve) status = 'delivered'
      return Response.json({
        id: 'trk_mock',
        object: 'Tracker',
        mode: 'production',
        carrier: 'UPS',
        tracking_code: '1Z999AA10123456784',
        status,
        est_delivery_date: '2026-12-23T10:00:00Z',
        signed_by: 'SECRET',
        tracking_details: status === 'delivered' ? [{ status, datetime: '2026-12-22T12:01:46-08:00' }] : [],
      })
    }
    throw Error('Unexpected provider')
  }
  return {
    options: {
      database: ':memory:',
      request,
      gmail: async () => 'fake-mail',
      easyPostKey: 'fake-carrier',
      now: () => new Date('2026-12-31T17:00:00Z'),
    },
    calls,
    fail: (fail: boolean) => {
      outage = fail
    },
  }
}
