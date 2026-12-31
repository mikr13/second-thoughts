import test from 'node:test'
import assert from 'node:assert/strict'
import { readGmail } from '../src/gmail.ts'
import { lifecycle } from '../src/lifecycle.ts'

const base = 'https://gmail.googleapis.com/gmail/v1/users/me/messages'
const token = 'mock-access-token'
function mail(id: string, body: string, when: string, html = false) {
  return {
    id,
    labelIds: ['INBOX', 'UNREAD'],
    internalDate: String(Date.parse(when)),
    payload: {
      mimeType: 'multipart/mixed',
      headers: [
        { name: 'From', value: 'Temu <orders@notify.temu.com>' },
        { name: 'Subject', value: 'Your order PO-211-987654321098765' },
        {
          name: 'Authentication-Results',
          value: 'mx.google.com;\r\n dkim=pass;\r\n dmarc=pass (p=REJECT) header.from=notify.temu.com',
        },
      ],
      parts: [
        { mimeType: 'application/pdf', body: { attachmentId: 'dont-download-me' } },
        {
          mimeType: 'text/plain',
          filename: 'untrusted.txt',
          body: { data: Buffer.from('Delivered on 2026-12-25').toString('base64url') },
        },
        {
          mimeType: 'message/rfc822',
          parts: [
            {
              mimeType: 'text/plain',
              body: { data: Buffer.from('Delivered on 2026-12-26').toString('base64url') },
            },
          ],
        },
        {
          mimeType: 'multipart/alternative',
          parts: [
            {
              mimeType: html ? 'text/html' : 'text/plain',
              body: { data: Buffer.from(body).toString('base64url') },
            },
          ],
        },
      ],
    },
  }
}

function loader(records: ReturnType<typeof mail>[], paged = false) {
  const calls: string[] = []
  const mock: typeof fetch = async (url, options) => {
    assert.equal(options?.method, 'GET')
    assert.equal(options?.redirect, 'error')
    assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer ' + token)
    assert.ok(options?.signal)
    calls.push(String(url))
    const u = new URL(String(url))
    if (u.origin + u.pathname === base) {
      let ids = records.map(({ id }) => ({ id }))
      if (paged && !u.searchParams.has('pageToken'))
        return Response.json({ messages: ids.slice(0, 1), nextPageToken: 'continue' })
      return Response.json({ messages: ids })
    }
    assert.ok(String(url).startsWith(base + '/'))
    assert.equal(u.searchParams.get('format'), 'full')
    const record = records.find((r) => u.pathname.endsWith('/' + r.id))
    assert.ok(record)
    return Response.json(record)
  }
  return { calls, mock }
}

test('Read-only Gmail list and get follow pagination, suppress duplicates and attachments and preserve chronology', async () => {
  const order = mail(
    'm1',
    'Item: Travel mug\nPrice: $29.00\nPurchased: Dec 19, 2026\nReturns within 14 days of delivery',
    '2026-12-19T15:02:00Z',
  )
  const shipped = mail(
    'm2',
    '<p>Shipped</p><p>Estimated delivery: Dec 26, 2026</p><p>Carrier: FedEx</p><p>Tracking #: 123456001123</p>',
    '2026-12-21T16:00:00Z',
    true,
  )
  const delivered = mail('m3', 'Delivered: 2026-12-25T13:00:00-07:00', '2026-12-28T16:00:00Z')
  const { calls, mock } = loader([delivered, shipped, order], true)
  const result = await readGmail(token, mock)
  const first = new URL(calls[0])
  const q = first.searchParams.get('q')!
  assert.match(q, /newer_than:90d/)
  assert.match(q, /from:amazon\.com/)
  assert.match(q, /subject:delivered/)
  assert.equal(new URL(calls[1]).searchParams.get('pageToken'), 'continue')
  assert.equal(calls.length, 5)
  assert.equal(result.scanned, 3)
  assert.equal(result.skipped, 0)
  assert.equal(result.truncated, false)
  assert.equal(result.events.length, 3)
  assert.equal(result.events[0].at, '2026-12-19T15:02:00.000Z')
  assert.equal(result.events[0].source, 'gmail')
  assert.equal(result.events[0].delivered, undefined)
  assert.equal(result.events[1].eta, '2026-12-26')
  assert.equal(result.events[1].delivered, undefined)
  assert.equal(result.events[2].delivered, '2026-12-25')
  assert.doesNotMatch(JSON.stringify(result), /notify\.temu|mock-access-token|attachment|m1/)
  const { items, unmatched } = lifecycle(result.events, '2026-12-31')
  assert.equal(unmatched, 0)
  assert.equal(items.length, 1)
  assert.equal(items[0].tracking, '123456001123')
  assert.equal(items[0].deadline, '2027-01-08')
})

test('Mail without aligned Gmail DMARC, unsafe senders, sent mail, forwards and unsupported templates are skipped', async () => {
  const messages = Array.from({ length: 8 }, (_, i) => mail('m' + i, 'Item: Mug\nPrice: $45', '2026-12-01'))
  const auth = messages[0].payload.headers[2]
  auth.value = 'mx.google.com; dmarc=fail header.from=notify.temu.com'
  messages[0].payload.headers.push(messages[1].payload.headers[2])
  messages[1].payload.headers[0].value = 'Temu <attacker@notify.temu.com.invalid>'
  messages[2].payload.headers[0].value = 'Temu <service@temu.com>'
  messages[3].payload.headers[2].value = 'mx.google.com.invalid; dmarc=pass header.from=notify.temu.com'
  messages[4].payload.headers.push(messages[4].payload.headers[0])
  messages[5].labelIds.push('SENT')
  messages[6].payload.headers[1].value = 'Fwd: Your order PO-211-987654321098765'
  messages[7].payload.parts.pop()
  const { mock } = loader(messages)
  assert.deepEqual(await readGmail(token, mock), { scanned: 8, skipped: 8, truncated: false, events: [] })
})

test('Bounded imports expose truncation and incremental filter without following arbitrary IDs or redirects', async () => {
  const { calls, mock } = loader(Array.from({ length: 51 }, (_, i) => mail('m' + i, 'Shipped', '2026-12-20')))
  const result = await readGmail(token, mock, '2026-12-14T17:00:00Z')
  assert.equal(result.truncated, true)
  assert.equal(result.scanned, 50)
  assert.equal(calls.length, 51)
  assert.ok(
    new URL(calls[0]).searchParams.get('q')?.includes('after:' + Date.parse('2026-12-14T17:00:00Z') / 1000),
  )
  await assert.rejects(
    readGmail(token, async () => Response.json({ messages: [{ id: '../../other' }] })),
    /gmail_id/,
  )
  await assert.rejects(
    readGmail(token, async () => Response.redirect('https://example.org')),
    /gmail_http_302/,
  )
  await assert.rejects(
    readGmail(token, async () => Response.json({ nextPageToken: 'again' })),
    /gmail_page/,
  )
  await assert.rejects(
    readGmail(token, async () => new Response('x'.repeat(1024 * 1024 + 1))),
    /gmail_size/,
  )
})

test('Network failure rejects the batch without exposing tokens, bodies, URLs or earlier partial results', async () => {
  const { mock } = loader([mail('m1', 'Shipped', '2026-12-20'), mail('m2', 'Shipped', '2026-12-21')])
  await assert.rejects(
    readGmail(token, (url, opts) => {
      if (String(url).includes('/m2?')) throw Error(token + ' secret response ' + url)
      return mock(url, opts)
    }),
    { name: 'GmailError', message: 'gmail_unavailable' },
  )
  await assert.rejects(
    readGmail(token, async () => new Response(token, { status: 401 })),
    { name: 'GmailError', message: 'gmail_http_401' },
  )
  assert.deepEqual(await readGmail(token, async () => Response.json({})), {
    scanned: 0,
    skipped: 0,
    events: [],
    truncated: false,
  })
})
