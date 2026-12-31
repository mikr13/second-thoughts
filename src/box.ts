// This module never asks Box for a list of folders or follows links from metadata.
// Only a server-configured folder and its directly listed, versioned files are read.
export type BoxSource = { gateway: string; folderId: string }
export type BoxDocument = { id: string; fileId: string; version: string; text: string }
type Entry = Omit<BoxDocument, 'text'> & { size: number }
const maxFiles = 25
const maxBytes = 64 * 1024
const numeric = (s: unknown): s is string => typeof s === 'string' && /^[1-9]\d{0,30}$/.test(s)

export class BoxError extends Error {
  constructor(code: string) {
    super(code)
    this.name = 'BoxError'
  }
}

// Validate against the two documented gateway origins. The connection ID comes
// from Fly discovery and must never be accepted from a browser request.
export function boxBase(gateway: string) {
  if (
    !/^(http:\/\/sprite\.internal|https:\/\/api\.sprites\.dev)\/v1\/gateway\/box(\/[\w-]+)?\/?$/.test(gateway)
  ) {
    throw new BoxError('box_gateway')
  }
  return gateway.replace(/\/$/, '')
}

async function bytes(response: Response, limit: number) {
  if (
    response.status !== 200 ||
    !response.body ||
    (!response.headers.has('content-encoding') && Number(response.headers.get('content-length')) > limit)
  ) {
    await response.body?.cancel()
    throw new BoxError(response.status === 200 ? 'box_size' : 'box_http_' + response.status)
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit) throw new BoxError('box_size')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

function entry(raw: Record<string, unknown>): Entry {
  const { id, name, file_version, size } = raw
  if (
    !numeric(id) ||
    typeof file_version !== 'object' ||
    !file_version ||
    !('id' in file_version) ||
    !numeric(file_version.id) ||
    typeof name !== 'string' ||
    !/^[\p{L}\p{N}_(-][\p{L}\p{N}\p{M} ._()-]{0,249}\.txt$/iu.test(name) ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > maxBytes
  ) {
    throw new BoxError('box_unsupported_file')
  }
  return { fileId: id, id: name.normalize('NFC'), version: file_version.id, size }
}

async function inventory(endpoint: string, request: typeof fetch, signal: AbortSignal) {
  const entries: Entry[] = []
  const seen = new Set<string>()
  const names = new Set<string>()
  const params = new URLSearchParams({
    usemarker: 'true',
    fields: 'type,id,name,size,file_version',
    limit: '100',
  })
  for (let page = 0; page < 10; page++) {
    const res = await request(endpoint + '?' + params, { signal, redirect: 'manual' })
    const data = JSON.parse((await bytes(res, 256 * 1024)).toString('utf8'))
    if (!Array.isArray(data?.entries) || 'offset' in data || 'total_count' in data) {
      throw new BoxError('box_inventory')
    }
    for (const raw of data.entries) {
      if (raw?.type === 'folder' || raw?.type === 'web_link') continue
      if (raw?.type !== 'file') throw new BoxError('box_inventory')
      if (entries.length >= maxFiles) throw new BoxError('box_file_limit')
      const item = entry(raw)
      if (seen.has(item.fileId) || names.has(item.id.toLowerCase())) throw new BoxError('box_duplicate')
      seen.add(item.fileId)
      names.add(item.id.toLowerCase())
      entries.push(item)
    }
    const next = data.next_marker
    // Box omits next_marker on some short final pages, including via Fly.
    const shortFinal =
      next === undefined &&
      Number.isInteger(data.limit) &&
      data.limit <= 100 &&
      data.entries.length < data.limit
    if (next === null || next === '' || shortFinal)
      return entries.sort((a, b) => a.fileId.localeCompare(b.fileId))
    if (typeof next !== 'string' || next.length > 4096) throw new BoxError('box_marker')
    params.set('marker', next)
  }
  throw new BoxError('box_page_limit')
}

async function download(
  base: string,
  item: Entry,
  request: typeof fetch,
  signal: AbortSignal,
): Promise<BoxDocument> {
  const { id, fileId, version, size } = item
  const opts = { signal, redirect: 'manual' } as const
  let res = await request(base + '/2.0/files/' + fileId + '/content?version=' + version, opts)
  // Typically Fly streams content directly. If Box returns its documented 302,
  // permit only one signed HTTPS download from the exact Box content host.
  if (res.status === 302) {
    await res.body?.cancel()
    const target = new URL(res.headers.get('location') ?? '')
    if (
      target.origin !== 'https://dl.boxcloud.com' ||
      target.username ||
      target.password ||
      !target.pathname.startsWith('/d/')
    )
      throw new BoxError('box_redirect')
    res = await request(target.href, opts)
  }
  const body = await bytes(res, size)
  if (body.length !== size) throw new BoxError('box_truncated')
  const text = new TextDecoder('utf-8', { fatal: true }).decode(body)
  if (text.includes('\0') || !text.trim()) throw new BoxError('box_invalid_text')
  return { id, fileId, version, text }
}

export async function readBox(
  { gateway, folderId }: BoxSource,
  request: typeof fetch = fetch,
): Promise<BoxDocument[]> {
  const base = boxBase(gateway)
  if (!numeric(folderId)) throw new BoxError('box_folder')
  const endpoint = base + '/2.0/folders/' + folderId + '/items'
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)])
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const before = await inventory(endpoint, request, signal)
      const docs: BoxDocument[] = []
      for (let i = 0; i < before.length; i += 3) {
        const group = before.slice(i, i + 3)
        docs.push(...(await Promise.all(group.map((item) => download(base, item, request, signal)))))
      }
      const after = await inventory(endpoint, request, signal)
      if (JSON.stringify(before) === JSON.stringify(after)) return docs
    }
    throw new BoxError('box_changed')
  } catch (error) {
    // Fetch and JSON exceptions can contain signed URLs or untrusted body snippets.
    if (error instanceof BoxError) throw error
    throw new BoxError(signal.aborted ? 'box_timeout' : 'box_unavailable')
  } finally {
    controller.abort()
  }
}
