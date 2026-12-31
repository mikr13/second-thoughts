import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'

const scope = 'https://www.googleapis.com/auth/gmail.readonly'
type Credentials = { client_id: string; client_secret: string }
export type Grant = Credentials & { refresh_token: string }
function valid(value: unknown): value is string {
  return typeof value === 'string' && !!value && !/\s/.test(value) && value.length < 4096
}

export function authorize(client: Credentials, redirect: string) {
  if (
    !valid(client?.client_id) ||
    !valid(client?.client_secret) ||
    !/^http:\/\/127\.0\.0\.1:\d+\/$/.test(redirect)
  )
    throw Error('Invalid Gmail desktop credentials or redirect.')
  const verifier = randomBytes(48).toString('base64url')
  const state = randomBytes(32).toString('base64url')
  const params = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: redirect,
    scope,
    response_type: 'code',
    access_type: 'offline',
    prompt: 'consent',
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  })
  let used = false
  return {
    url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params,
    async finish(callback: URL, request: typeof fetch = fetch): Promise<Grant> {
      const code = callback.searchParams.get('code')
      if (
        used ||
        callback.searchParams.getAll('state').length !== 1 ||
        callback.searchParams.getAll('code').length !== 1 ||
        callback.origin + callback.pathname !== redirect ||
        callback.searchParams.get('state') !== state ||
        !valid(code) ||
        callback.searchParams.has('error')
      )
        throw Error('Invalid or cancelled authorization.')
      used = true
      const data = await exchange(
        {
          client_id: client.client_id,
          client_secret: client.client_secret,
          code,
          redirect_uri: redirect,
          code_verifier: verifier,
          grant_type: 'authorization_code',
        },
        request,
      )
      if (!valid(data.refresh_token) || data.scope !== scope) throw Error('Read-only consent required.')
      return {
        client_id: client.client_id,
        client_secret: client.client_secret,
        refresh_token: data.refresh_token,
      }
    },
  }
}

async function exchange(params: Record<string, string>, request: typeof fetch) {
  const response = await request('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams(params),
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) throw Error('Gmail authorization failed.')
  const data = await response.json()
  if (!valid(data?.access_token) || (data.scope && data.scope !== scope)) throw Error('Gmail access denied.')
  return data
}

// Do not read the grant or contact Google until the owner requests a sync.
export function gmailToken(path: string, request: typeof fetch = fetch) {
  return async (): Promise<string> => {
    const file = statSync(path)
    if (!file.isFile() || file.mode & 0o077)
      throw Error('Restrict Gmail grant permissions to the file owner.')
    const { client_id, client_secret, refresh_token } = JSON.parse(readFileSync(path, 'utf8'))
    if (![client_id, client_secret, refresh_token].every(valid)) throw Error('Invalid grant.')
    const data = await exchange(
      { client_id, client_secret, refresh_token, grant_type: 'refresh_token' },
      request,
    )
    return data.access_token
  }
}
