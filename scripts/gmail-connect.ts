// Explicit local desktop flow. Writes an owner-only grant, never prints a token.
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { authorize } from '../src/oauth.ts'

async function connect() {
  const path = process.argv[2]
  if (!path) throw Error('Supply the downloaded Desktop app JSON path.')
  const { installed } = JSON.parse(readFileSync(path, 'utf8'))
  const output = '.data/gmail-grant.json'
  if (existsSync(output)) throw Error('Move the existing grant before connecting a new account.')
  mkdirSync('.data', { recursive: true, mode: 0o700 })
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw Error('No callback port.')
    const host = '127.0.0.1:' + addr.port
    const redirect = 'http://' + host + '/'
    const flow = authorize(installed, redirect)
    const timeout = setTimeout(() => {
      process.exitCode = 1
      server.close()
    }, 180000)
    server.on('request', async (req, res) => {
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      if (req.headers.host !== host || req.method !== 'GET' || !req.url?.startsWith('/?')) {
        res.writeHead(404).end()
        return
      }
      try {
        const grant = await flow.finish(new URL(req.url, redirect))
        writeFileSync(output, JSON.stringify(grant), { flag: 'wx', mode: 0o600 })
        res.end('Gmail connected. Close this window and restart Second Thoughts.')
        console.log('Read-only access configured in .data/gmail-grant.json.')
        clearTimeout(timeout)
        server.close()
      } catch {
        process.exitCode = 1
        res.writeHead(400).end('Authorization failed. Run the connection command to retry.')
        clearTimeout(timeout)
        server.close()
      }
    })
    console.log(
      'Open this URL on this computer within three minutes to authorize read-only Gmail access.\n' + flow.url,
    )
  } catch (error) {
    server.close()
    throw error
  }
}
connect().catch(() => {
  console.error(
    'Could not connect. Use npm run gmail:connect -- /path/to/desktop-client.json and check that .data/gmail-grant.json does not already exist.',
  )
  process.exitCode = 1
})
