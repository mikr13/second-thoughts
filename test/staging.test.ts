import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from '../src/http.ts'
import { readBox } from '../src/box.ts'
import { seedBox } from '../scripts/seed.ts'

test('exact deployment sequence against in-memory Box, including restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'staging-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const folderId = '12345'
  const gateway = 'http://sprite.internal/v1/gateway/box/local'
  const files: { name: string; contents: string }[] = []
  let name = ''
  const fake: typeof fetch = async (input, init) => {
    const path = String(input).split('?')[0].slice(gateway.length)
    if (path === '/2.0/folders' && init?.method === 'POST') {
      name = JSON.parse(String(init.body)).name
      return Response.json({ id: folderId, name, type: 'folder' }, { status: 201 })
    }
    if (path === '/upload/files/content' && init?.method === 'POST') {
      const body = init.body as FormData
      const file = body.get('file') as File
      const attr = JSON.parse(String(body.get('attributes')))
      assert.deepEqual(attr, { name: file.name, parent: { id: folderId } })
      assert.ok(!files.some((f) => f.name === file.name))
      files.push({ name: file.name, contents: await file.text() })
      return Response.json({ entries: [{ name: file.name }] }, { status: 201 })
    }
    if (path === '/2.0/folders/' + folderId) return Response.json({ id: folderId, name, type: 'folder' })
    if (path === '/2.0/folders/' + folderId + '/items')
      return Response.json({
        entries: files.map((f, i) => ({
          type: 'file',
          id: String(i + 1),
          name: f.name,
          size: Buffer.byteLength(f.contents),
          file_version: { id: '12' },
        })),
        next_marker: null,
      })
    const file = path.match(/^\/2.0\/files\/(\d+)\/content$/)
    if (file) return new Response(files[Number(file[1]) - 1].contents)
    throw Error('Unexpected request')
  }
  const box = () => readBox({ gateway, folderId }, fake)
  async function start() {
    const server = app({ database: join(dir, 'test.db'), box, boxDate: '2026-12-31' })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(async () => {
      if (server.listening) await server[Symbol.asyncDispose]()
    })
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const CHECK_URL = 'http://127.0.0.1:' + address.port
    const smoke = async (stage: string) => {
      const { stdout } = await promisify(execFile)(process.execPath, ['scripts/smoke.ts', stage], {
        env: { ...process.env, CHECK_URL },
      })
      return JSON.parse(stdout)
    }
    return { server, smoke }
  }
  await seedBox(gateway, ['--create-demo', '--initial-only'], fake, dir)
  const first = await start()
  await first.smoke('initial')
  await seedBox(gateway, ['--add-proof', folderId], fake, dir)
  const completed = await first.smoke('complete')
  await first.server[Symbol.asyncDispose]()
  const second = await start()
  const restarted = await second.smoke('restart')
  assert.equal(restarted.scannedAt, completed.scannedAt)
})
