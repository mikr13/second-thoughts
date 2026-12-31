import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { authorize, gmailToken } from '../src/oauth.ts'

const client = { client_id: 'synthetic.apps.example.org', client_secret: 'mock-secret' }
const redirect = 'http://127.0.0.1:43210/'
const scope = 'https://www.googleapis.com/auth/gmail.readonly'
const data = {
  access_token: 'access-123',
  refresh_token: 'refresh-123',
  scope,
  expires_in: 3600,
  token_type: 'Bearer',
}

function start() {
  const flow = authorize(client, redirect)
  const url = new URL(flow.url)
  const urlState = url.searchParams.get('state')!
  const callback = new URL(redirect)
  callback.searchParams.set('state', urlState)
  callback.searchParams.set('code', 'synthetic-code')
  return { flow, url, callback }
}

function exchange(url: Parameters<typeof fetch>[0], opts?: RequestInit) {
  assert.equal(url, 'https://oauth2.googleapis.com/token')
  assert.equal(opts?.method, 'POST')
  assert.equal(opts.redirect, 'error')
  assert.ok(opts.signal)
  assert.ok(opts.body instanceof URLSearchParams)
  assert.equal(opts.body.get('client_id'), client.client_id)
  assert.equal(opts.body.get('client_secret'), client.client_secret)
  return opts.body
}

test('Desktop OAuth requests only Gmail read access, fresh state and S256 PKCE tied to the loopback callback', async () => {
  const { flow, url, callback } = start()
  const query = url.searchParams
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
  assert.equal(query.get('scope'), scope)
  assert.equal(query.get('redirect_uri'), redirect)
  assert.equal(query.get('client_id'), client.client_id)
  assert.equal(query.get('access_type'), 'offline')
  assert.equal(query.get('response_type'), 'code')
  assert.equal(query.get('code_challenge_method'), 'S256')
  assert.match(query.get('state')!, /^[\w-]{32,}$/)
  assert.doesNotMatch(url.toString(), /mock-secret|code_verifier|refresh-123/)
  const next = start()
  for (const field of ['state', 'code_challenge'])
    assert.notEqual(query.get(field), next.url.searchParams.get(field))
  let calls = 0
  const mock: typeof fetch = async (url, opts) => {
    calls++
    const body = exchange(url, opts)
    assert.equal(body.get('grant_type'), 'authorization_code')
    assert.equal(body.get('code'), 'synthetic-code')
    assert.equal(body.get('redirect_uri'), redirect)
    const verifier = body.get('code_verifier')!
    assert.match(verifier, /^[\w.~\-]{43,128}$/)
    assert.equal(createHash('sha256').update(verifier).digest('base64url'), query.get('code_challenge'))
    return Response.json(data)
  }
  const grant = await flow.finish(callback, mock)
  assert.deepEqual(grant, { ...client, refresh_token: data.refresh_token })
  await assert.rejects(flow.finish(callback, mock))
  assert.equal(calls, 1)
})

test('Invalid client settings, redirect, state, code and cancelled consent cannot initiate an exchange', async () => {
  assert.throws(() => authorize({ ...client, client_secret: '' }, redirect))
  for (const url of ['https://example.org/', 'http://0.0.0.0:3190/', 'http://127.0.0.1:43210/callback']) {
    assert.throws(() => authorize(client, url))
  }
  const { flow, callback } = start()
  let calls = 0
  const mock: typeof fetch = async () => {
    calls++
    return Response.json(data)
  }
  for (const change of [
    (url: URL) => {
      url.port = '43211'
    },
    (url: URL) => {
      url.hostname = 'example.org'
    },
    (url: URL) => {
      url.pathname = '/other'
    },
    (url: URL) => url.searchParams.set('error', 'access_denied'),
    (url: URL) => url.searchParams.set('state', 'incorrect'),
    (url: URL) => url.searchParams.delete('state'),
    (url: URL) => url.searchParams.delete('code'),
    (url: URL) => url.searchParams.set('code', 'invalid code'),
  ]) {
    const url = new URL(callback)
    change(url)
    await assert.rejects(flow.finish(url, mock))
  }
  assert.equal(calls, 0)
})

test('Grant exchange fails closed on incomplete access, broader scopes, HTTP and provider errors', async () => {
  for (const response of [
    Response.json({ ...data, scope: scope + ' https://www.googleapis.com/auth/gmail.send' }),
    Response.json({ ...data, scope: undefined }),
    Response.json({ ...data, access_token: '' }),
    Response.json({ ...data, refresh_token: undefined }),
    Response.json({ error: 'invalid_grant' }, { status: 400 }),
    Response.redirect('https://example.org'),
    new Response('invalid'),
  ]) {
    const { flow, callback } = start()
    await assert.rejects(flow.finish(callback, async () => response))
    await assert.rejects(flow.finish(callback, async () => Response.json(data)))
  }
})

test('Grant refresh is lazy and checks private file permissions and contents before the request', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'thoughts-grant-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const path = join(folder, 'synthetic.json')
  let calls = 0
  const refresh = gmailToken(path, async (url, opts) => {
    calls++
    const body = exchange(url, opts)
    assert.equal(body.get('grant_type'), 'refresh_token')
    assert.equal(body.get('refresh_token'), data.refresh_token)
    assert.equal(body.has('code'), false)
    return Response.json({ access_token: data.access_token, scope, expires_in: 3600, token_type: 'Bearer' })
  })
  assert.equal(calls, 0)
  await assert.rejects(refresh())
  writeFileSync(path, JSON.stringify(client), { mode: 0o600 })
  await assert.rejects(refresh())
  writeFileSync(path, JSON.stringify({ ...client, refresh_token: data.refresh_token }))
  for (const mode of [0o640, 0o604]) {
    chmodSync(path, mode)
    await assert.rejects(refresh(), /permission/i)
  }
  assert.equal(calls, 0)
  chmodSync(path, 0o600)
  assert.equal(await refresh(), data.access_token)
  assert.equal(calls, 1)
  for (const response of [
    Response.json({ ...data, scope: 'https://mail.google.com/' }),
    Response.json({ error: 'revoked' }, { status: 401 }),
    Response.json({ expires_in: 300 }),
  ])
    await assert.rejects(gmailToken(path, async () => response)())
})
