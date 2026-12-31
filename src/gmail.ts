import { parseMerchant, senderDomain, domains } from './merchants.ts'
import type { Fact } from './purchases.ts'

const endpoint = 'https://gmail.googleapis.com/gmail/v1/users/me/messages'
const maxMessages = 50
const maxBytes = 1024 * 1024

export class GmailError extends Error {
  constructor(code: string) {
    super(code)
    this.name = 'GmailError'
  }
}

type Header = { name: string; value: string }
type Part = {
  headers?: Header[]
  filename?: string
  mimeType?: string
  body?: { data?: string; attachmentId?: string }
  parts?: Part[]
}

function headers(part: Part, name: string) {
  return (part.headers ?? []).filter((h) => h.name.toLowerCase() === name).map((h) => h.value.trim())
}

// Use Gmail's topmost authentication summary, never an arbitrary successful
// result further down the header chain. Require aligned DMARC and sender.
function trusted(part: Part) {
  const from = headers(part, 'from')
  if (from.length !== 1) return
  const domain = senderDomain(from[0])
  if (!domain) return
  const auth = headers(part, 'authentication-results')[0] ?? ''
  if (!/^mx\.google\.com\s*;/i.test(auth)) return
  const dmarc = auth.split(';').find((s) => /^\s*dmarc=/i.test(s))
  if (!dmarc || !/^\s*dmarc=pass\s/i.test(dmarc)) return
  const aligned = dmarc.match(/\sheader\.from=([a-z0-9.-]+)(?:\s|$)/i)?.[1].toLowerCase()
  if (aligned === domain) return from[0]
}

function bodies(part: Part, result: { text: string; html: string }, depth = 0) {
  if (depth > 10 || part.filename || part.body?.attachmentId) return
  if (headers(part, 'content-disposition').some((v) => /^attachment/i.test(v))) return
  const type = part.mimeType?.toLowerCase()
  if (type?.startsWith('multipart/')) {
    for (const nested of part.parts ?? []) bodies(nested, result, depth + 1)
    return
  }
  // No external attachment requests, forwarded RFC822 messages or remote URLs.
  if (type !== 'text/plain' && type !== 'text/html') return
  const data = part.body?.data
  if (!data || data.length > 350000 || !/^[A-Za-z\d_-]+={0,2}$/.test(data)) return
  const value = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(data, 'base64url'))
  if (type === 'text/plain' && !result.text) result.text = value
  if (type === 'text/html' && !result.html) result.html = value
}

function extract(payload: Part, stamp: string): Fact[] {
  try {
    const from = trusted(payload)
    if (!from) return []
    const subject = headers(payload, 'subject')[0] ?? ''
    // Marketplace messages between users are not confirmations from the store.
    if (/^(?:re|fw|fwd):|message from|contact seller|sent you a message/i.test(subject)) return []
    const content = { text: '', html: '' }
    bodies(payload, content)
    if (!content.text && !content.html) return []
    const at = new Date(Number(stamp)).toISOString()
    return parseMerchant({ ...content, subject, from, at, source: 'gmail' })
  } catch {
    // Unsupported MIME and invalid encodings count as skipped messages.
    return []
  }
}

// The caller supplies a short-lived OAuth access token with gmail.readonly.
// Use one deadline for the whole scan. HTTP/JSON failures abort it atomically.
export async function readGmail(
  accessToken: string,
  request: typeof fetch = fetch,
  after?: string,
  resume?: { before: string; pageToken?: string },
) {
  if (!accessToken || /\s/.test(accessToken)) throw new GmailError('gmail_token')
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000)])
  async function get(suffix: string) {
    const res = await request(endpoint + suffix, {
      method: 'GET',
      signal,
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + accessToken },
    })
    if (res.status !== 200 || !res.body) {
      await res.body?.cancel()
      throw new GmailError('gmail_http_' + res.status)
    }
    const chunks: Uint8Array[] = []
    let bytes = 0
    for await (const chunk of res.body) {
      bytes += chunk.length
      if (bytes > maxBytes) throw new GmailError('gmail_size')
      chunks.push(chunk)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }

  try {
    const since = after && Date.parse(after)
    if (after && !Number.isFinite(since)) throw new GmailError('gmail_after')
    const q = [
      since ? 'after:' + Math.floor(Number(since) / 1000) : 'newer_than:90d',
      ...(resume ? ['before:' + Math.ceil(Date.parse(resume.before) / 1000)] : []),
      '-in:sent -in:drafts -in:spam -in:trash',
      '{' +
        Object.keys(domains)
          .map((domain) => 'from:' + domain)
          .join(' ') +
        '}',
      '{subject:order subject:ordered subject:confirmed subject:arriving subject:delivery subject:delivered subject:shipped subject:return subject:refund subject:package subject:tracking subject:purchase}',
    ].join(' ')
    const params = new URLSearchParams({
      q,
      maxResults: String(maxMessages),
      fields: 'messages(id),nextPageToken',
    })
    const ids = new Set<string>()
    const tokens = new Set<string>()
    if (resume?.pageToken) {
      params.set('pageToken', resume.pageToken)
      tokens.add(resume.pageToken)
    }
    let continuation: string | undefined
    let truncated = false
    for (let page = 0; page < 5; page++) {
      params.set('maxResults', String(maxMessages - ids.size))
      const result = await get('?' + params)
      if (
        !result ||
        typeof result !== 'object' ||
        Array.isArray(result) ||
        !Array.isArray(result.messages ?? [])
      )
        throw new GmailError('gmail_list')
      for (const record of result.messages ?? []) {
        if (typeof record?.id !== 'string' || !/^[\w-]{1,128}$/.test(record.id))
          throw new GmailError('gmail_id')
        if (ids.size >= maxMessages && !ids.has(record.id)) {
          truncated = true
          break
        }
        ids.add(record.id)
      }
      const next = result.nextPageToken
      if (!next) break
      if (typeof next !== 'string' || next.length > 4096 || tokens.has(next))
        throw new GmailError('gmail_page')
      if (ids.size === maxMessages || page === 4) {
        continuation = next
        truncated = true
        break
      }
      tokens.add(next)
      params.set('pageToken', next)
    }
    const messages = Array.from(ids)
    const events: Fact[] = []
    let skipped = 0
    for (let index = 0; index < messages.length; index += 3) {
      const batch = messages.slice(index, index + 3)
      const parsed = await Promise.all(
        batch.map(async (id) => {
          const data = await get('/' + id + '?format=full&fields=id,internalDate,labelIds,payload')
          if (data?.id !== id || !data.payload || typeof data.internalDate !== 'string')
            throw new GmailError('gmail_message')
          if (data.labelIds?.some((label: string) => ['DRAFT', 'SENT', 'SPAM', 'TRASH'].includes(label)))
            return []
          return extract(data.payload, data.internalDate)
        }),
      )
      for (const facts of parsed) {
        if (facts.length) events.push(...facts)
        else skipped++
      }
    }
    events.sort((a, b) => a.at!.localeCompare(b.at!))
    return { events, scanned: ids.size, skipped, truncated, ...(continuation ? { continuation } : {}) }
  } catch (error) {
    if (error instanceof GmailError) throw error
    throw new GmailError(signal.aborted ? 'gmail_timeout' : 'gmail_unavailable')
  } finally {
    controller.abort()
  }
}
