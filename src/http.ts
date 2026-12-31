import { randomBytes } from 'node:crypto'
import { bundledProof, digest } from './proof.ts'
import { createServer, type IncomingMessage } from 'node:http'
import { readFileSync, mkdirSync } from 'node:fs'
import { extname } from 'node:path'
import { createAgent, Problem, type Options } from './agent.ts'
import { readBox } from './box.ts'
import { createLedger, localSettings, type LedgerOptions } from './ledger.ts'

const mime: Record<string, string> = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.gz': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
}
function source(value: unknown) {
  if (value !== 'demo' && value !== 'box') throw new Problem(400, 'Select demo or Box.')
  return value
}
async function body(req: IncomingMessage, limit = 1024) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    throw new Problem(415, 'JSON required.')
  const data: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new Problem(413, 'Request too large.')
    data.push(chunk)
  }
  try {
    const value = JSON.parse(Buffer.concat(data).toString())
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  } catch {}
  throw new Problem(400, 'Invalid request.')
}
function selectSample(url: URL) {
  const input = url.searchParams.get('sample') ?? '0'
  if (input !== '0' && input !== '1') throw new Problem(400, 'Invalid workspace.')
  return input === '1'
}
export function app(options: Options, purchases?: LedgerOptions) {
  const agent = createAgent(options)
  const ledger = createLedger(
    purchases ?? { database: options.database, timezone: options.timezone, now: options.now },
  )
  const server = createServer(async (req, res) => {
    const nonce = randomBytes(18).toString('base64')
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'none'; worker-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    )
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cache-Control', 'no-store')
    function json(value: unknown, status = 200) {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(value))
    }
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const path = url.pathname
      const host = req.headers.host ?? ''
      if (!/^(?:localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.sprites\.app)(?::\d+)?$/i.test(host))
        throw new Problem(403, 'Invalid host.')
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (path === '/healthz') return json({ ok: true })
        if (path === '/api/purchases') return json(ledger.view(selectSample(url)))
        const reminder = path.match(/^\/api\/purchases\/([0-9a-f]{24})\/reminder\.ics$/)
        if (reminder) {
          const event = ledger.calendar(selectSample(url), reminder[1], url.searchParams.get('revision'))
          res.writeHead(200, {
            'content-type': 'text/calendar; charset=utf-8',
            'content-disposition': 'attachment; filename="second-thoughts.ics"',
          })
          return res.end(event)
        }
        if (path === '/api/returns') return json(agent.view(source(url.searchParams.get('mode') ?? 'demo')))
        const detail = path.match(/^\/api\/returns\/([0-9a-f]{24})$/)
        if (detail) {
          const data = agent.view(source(url.searchParams.get('mode') ?? 'demo'))
          const card = data.cards.find((c) => c.id === detail[1])
          if (!card) throw new Problem(404, 'Order not found.')
          return json({
            card,
            runId: data.runId,
            stale: data.stale,
            changes: data.changes.filter((c) => c.id === card.id),
          })
        }
        const file = path === '/' ? '_shell.html' : path.slice(1)
        const type = mime[extname(file)]
        if (type && /^(?:(?:assets|readers)\/)?[a-zA-Z0-9_-][\w.-]*$/.test(file)) {
          let content: Buffer
          try {
            content = readFileSync(new URL('../dist/client/' + file, import.meta.url))
          } catch {
            throw new Problem(404, 'File not found.')
          }
          res.writeHead(200, { 'content-type': type })
          return res.end(
            type === 'text/html'
              ? content.toString().replaceAll('<script', '<script nonce="' + nonce + '"')
              : content,
          )
        }
      } else if (req.method === 'POST') {
        const origin = req.headers.origin
        if (
          (origin && origin !== 'https://' + host && origin !== 'http://' + host) ||
          req.headers['sec-fetch-site'] === 'cross-site'
        )
          throw new Problem(403, 'Invalid origin.')
        if (path === '/api/purchases') return json(await ledger.change(await body(req, 140000)))
        const input = await body(req)
        const mode = source(input.mode)
        if (path === '/api/scans') {
          if (
            Object.keys(input).some((k) => !['mode', 'proof'].includes(k)) ||
            (mode === 'demo' && typeof input.proof !== 'boolean') ||
            (mode === 'box' && 'proof' in input)
          )
            throw new Problem(400, 'Invalid scan options.')
          return json(await agent.refresh(mode, input.proof === true))
        }
        const draft = path.match(/^\/api\/returns\/([0-9a-f]{24})\/draft$/)
        if (draft && typeof input.runId !== 'string') throw new Problem(400, 'Missing scan ID.')
        if (draft) return json({ draft: await agent.prepare(mode, String(input.runId), draft[1]) })
      }
      throw new Problem(404, 'Not found.')
    } catch (error) {
      if (error instanceof Problem) return json({ error: error.message }, error.status)
      json({ error: 'Unable to complete the request.' }, 500)
    }
  })
  server.on('close', agent.close)
  server.on('close', ledger.close)
  return server
}

if (import.meta.main) {
  const {
    BOX_GATEWAY: gateway,
    BOX_FOLDER_ID: folderId,
    BOX_DEMO_DATE: boxDate,
    STORE_TIMEZONE: timezone,
  } = process.env
  if (!!gateway !== !!folderId) throw Error('Provide both Box settings or neither.')
  mkdirSync('.data', { recursive: true, mode: 0o700 })
  const cache = {
    ...bundledProof(),
    ...(process.env.PROOF_CACHE ? JSON.parse(readFileSync(process.env.PROOF_CACHE, 'utf8')) : {}),
  }
  const server = app(
    {
      cache,
      database:
        '.data/returns-' +
        digest(JSON.stringify({ gateway, folderId, boxDate, timezone })).slice(0, 16) +
        '.sqlite',
      box: gateway && folderId ? () => readBox({ gateway, folderId }) : undefined,
      boxDate,
      timezone,
    },
    localSettings(),
  )
  const port = Number(process.env.PORT ?? 3190)
  server.listen(port, process.env.HOST ?? '127.0.0.1', () =>
    console.log('Second Thoughts listening on port ' + port),
  )
}
