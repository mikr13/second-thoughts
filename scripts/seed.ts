// One-time demo setup. Never loaded by the HTTP service. No discovery of other
// folders, arbitrary local uploads, overwrites, deletes, or automatic write retries.
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { boxBase } from '../src/box.ts'

const initial = [
  'initial/headphones.txt',
  'initial/scarf.txt',
  'initial/camera.txt',
  'initial/lark-policy.txt',
  'initial/finch-policy.txt',
]
const proof = 'prose/delivery.txt'
const validId = (s: unknown): s is string => typeof s === 'string' && /^[1-9]\d{0,30}$/.test(s)

class SetupError extends Error {}

export async function seedBox(
  gateway: string,
  args: string[],
  request: typeof fetch = fetch,
  directory = '.data',
) {
  const base = boxBase(gateway)
  const connection = createHash('sha256').update(base).digest('hex')
  const add = args.length === 2 && args[0] === '--add-proof' && validId(args[1])
  const start =
    args[0] === '--create-demo' && (args.length === 1 || (args.length === 2 && args[1] === '--initial-only'))
  if (!add && !start)
    throw new SetupError('Use --create-demo [--initial-only] or --add-proof <new demo folder ID>.')
  const paths = add ? [proof] : args[1] === '--initial-only' ? initial : [...initial, proof]
  const docs = paths.map((path) => ({
    name: path.split('/')[1],
    content: readFileSync(new URL('../fixtures/' + path, import.meta.url), 'utf8'),
  }))
  const opts = { redirect: 'error', signal: AbortSignal.timeout(60_000) } as const
  let folderId: string
  if (add) {
    folderId = args[1]
    const marker = JSON.parse(readFileSync(join(directory, 'seed-' + folderId + '.json'), 'utf8'))
    if (
      marker.connection !== connection ||
      marker.folderId !== folderId ||
      !/^Second Thoughts - Demo [0-9a-f-]{36}$/.test(marker.name)
    )
      throw new SetupError('Unknown demo folder.')
    const res = await request(base + '/2.0/folders/' + folderId + '?fields=id,type,name', opts)
    if (res.status !== 200) throw new SetupError('Folder check failed, status ' + res.status)
    const folder = await res.json()
    if (folder?.type !== 'folder' || folder.name !== marker.name || folder.id !== folderId) {
      throw new SetupError('Folder no longer matches the demo.')
    }
  } else {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const name = 'Second Thoughts - Demo ' + randomUUID()
    const res = await request(base + '/2.0/folders', {
      ...opts,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, parent: { id: '0' } }),
    })
    if (res.status !== 201) throw new SetupError('Create failed, status ' + res.status)
    const folder = await res.json()
    if (folder?.type !== 'folder' || folder.name !== name || !validId(folder.id)) {
      throw new SetupError('Unexpected folder response')
    }
    folderId = folder.id
    writeFileSync(
      join(directory, 'seed-' + folderId + '.json'),
      JSON.stringify({ folderId, connection, name }),
      { flag: 'wx', mode: 0o600 },
    )
  }
  let count = 0
  try {
    for (const doc of docs) {
      const form = new FormData()
      form.append('attributes', JSON.stringify({ name: doc.name, parent: { id: folderId } }))
      form.append('file', new Blob([doc.content], { type: 'text/plain' }), doc.name)
      const uploaded = await request(base + '/upload/files/content', { ...opts, method: 'POST', body: form })
      if (uploaded.status !== 201) throw new SetupError('Upload failed, status ' + uploaded.status)
      const result = await uploaded.json()
      if (result?.entries?.length !== 1 || result.entries[0]?.name !== doc.name) {
        throw new SetupError('Unexpected upload response')
      }
      count++
    }
  } catch (error) {
    const code = error instanceof SetupError ? error.message : 'Upload unconfirmed'
    throw new SetupError(code + ' after ' + count + ' confirmed uploads in new folder ' + folderId)
  }
  return { folderId, count }
}

if (import.meta.main) {
  try {
    if (!process.env.BOX_GATEWAY) throw new SetupError('Set BOX_GATEWAY from Fly connector discovery.')
    console.log(JSON.stringify(await seedBox(process.env.BOX_GATEWAY, process.argv.slice(2))))
  } catch (error) {
    console.error(
      error instanceof SetupError ? error.message : 'Box setup failed. Check gateway and local seed record.',
    )
    process.exitCode = 1
  }
}
