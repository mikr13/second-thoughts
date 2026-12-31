import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { scan, parse, draft, type Card, type Document } from './returns.ts'
import { bundledProof, digest, normalize, type ProofCache } from './proof.ts'
import { load } from './demo.ts'
import { BoxError, type BoxDocument } from './box.ts'

type Mode = 'box' | 'demo'
export type Options = {
  database: string
  box?: () => Promise<BoxDocument[]>
  boxDate?: string
  timezone?: string
  now?: () => Date
  cache?: ProofCache
}
type Change = { id: string; item: string; message: string }
type Snapshot = ReturnType<typeof scan> & {
  mode: Mode
  proof: boolean
  runId: string
  simulated: boolean
  scannedAt: string
  documentCount: number
  changes: Change[]
}
export class Problem extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
function diff(cards: Card[], before?: Snapshot): Change[] {
  if (!before) return []
  const changes: Change[] = []
  const prev = new Map(before.cards.map((c) => [c.id, c]))
  for (const c of cards) {
    const old = prev.get(c.id)
    prev.delete(c.id)
    let message = ''
    if (!old) message = 'New receipt. ' + c.explanation
    else if (!old.delivered && c.delivered && old.status === 'review' && c.deadline)
      message =
        'Delivery confirmed. ' +
        (c.status === 'today' ? 'Today is the last day to request a return.' : c.explanation)
    else if (old.delivered && !c.delivered && c.status === 'review')
      message = 'Delivery proof needs review. ' + c.explanation
    else if (old.status !== c.status || old.deadline !== c.deadline || old.reason !== c.reason)
      message = c.status === 'expired' ? 'The return window has closed.' : c.explanation
    else if (old.cents !== c.cents || old.item !== c.item) message = 'The receipt details changed.'
    if (message) changes.push({ id: c.id, item: c.item, message })
  }
  for (const c of prev.values())
    changes.push({ id: c.id, item: c.item, message: 'Receipt no longer in this folder.' })
  return changes
}

function inventory(files: (Document | BoxDocument)[]) {
  return files
    .map((d) => [d.id, 'fileId' in d ? d.fileId : '', 'version' in d ? d.version : '', digest(d.text)])
    .sort((a, b) => a[0].localeCompare(b[0]))
}

// A bounded second pass investigates orders whose policies actually require
// delivery. No mailbox queries, arbitrary URLs, or external actions.
export function investigate(files: Document[], today: string, cache: ProofCache) {
  const base = files.filter((d) => /^\s*(Receipt|Policy) \| /.test(d.text))
  const candidates = files.filter((d) => !base.includes(d))
  const initial = scan(base, today)
  const missing = initial.cards.filter((c) => c.reason === 'Missing delivery date')
  // Index once, then look up only the orders whose missing delivery date
  // could change a decision. Preserve every match so conflicts stay visible.
  const confirmations = new Map<string, Document[]>()
  for (const candidate of candidates) {
    const verified = normalize(candidate, cache)
    const fact = parse(verified)
    if (fact.kind !== 'Delivery') throw Error('Unexpected document')
    const matches = confirmations.get(fact.key) ?? []
    matches.push(verified)
    confirmations.set(fact.key, matches)
  }
  const resolved = missing.flatMap((c) => confirmations.get(JSON.stringify([c.store, c.order])) ?? [])
  const result = resolved.length ? scan([...base, ...resolved], today) : initial
  for (const card of result.cards) {
    for (const evidence of card.evidence) {
      const source = candidates.find((f) => f.id === evidence.id)
      if (!source) continue
      const claim = cache[digest(source.text)]
      if (!claim) continue
      evidence.lines = source.text
        .split(/\r?\n/)
        .map((text, i) => ({ number: i + 1, text }))
        .filter((l) => l.text === claim.storeQuote || l.text === claim.deliveryQuote)
    }
  }
  return { ...result, proof: missing.some((m) => result.cards.some((c) => c.id === m.id && c.delivered)) }
}

export function createAgent(options: Options) {
  const db = new DatabaseSync(options.database)
  db.exec(`
    PRAGMA busy_timeout=3000;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS snapshots (
      seq INTEGER PRIMARY KEY, mode TEXT NOT NULL, payload TEXT NOT NULL, inventory TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS failures(mode TEXT PRIMARY KEY, reason TEXT NOT NULL);
  `)
  const cache = options.cache ?? bundledProof()
  const now = options.now ?? (() => new Date())
  const clock = new Intl.DateTimeFormat('sv-SE', {
    timeZone: options.timezone ?? 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const today = (mode: Mode) => (mode === 'demo' ? '2026-12-31' : (options.boxDate ?? clock.format(now())))
  const boxEnabled = !!options.box
  const running = new Map<Mode, Promise<ReturnType<typeof view>>>()
  function latest(mode: Mode) {
    const row = db
      .prepare('SELECT payload,inventory FROM snapshots WHERE mode=? ORDER BY seq DESC LIMIT 1')
      .get(mode)
    if (row)
      return { snapshot: JSON.parse(String(row.payload)) as Snapshot, inventory: String(row.inventory) }
  }
  function failure(mode: Mode, message: string) {
    db.prepare('INSERT OR REPLACE INTO failures VALUES(?,?)').run(mode, message)
  }
  function view(mode: Mode) {
    if (mode === 'box' && !boxEnabled) throw new Problem(409, 'Box is not configured.')
    const snapshot = latest(mode)?.snapshot
    const error = db.prepare('SELECT reason FROM failures WHERE mode=?').get(mode)?.reason
    if (!snapshot) throw new Problem(error ? 503 : 404, String(error ?? 'Scan this folder first.'))
    const reason =
      error ||
      (snapshot.today !== today(mode) ||
      (mode === 'box' && now().getTime() - Date.parse(snapshot.scannedAt) > 15 * 60 * 1000)
        ? 'Refresh to check current return windows.'
        : '')
    return {
      ...snapshot,
      boxEnabled,
      stale: !!reason,
      ...(reason ? { error: String(reason), actionableCents: 0, changes: [] } : {}),
    }
  }
  function publish(mode: Mode, files: Document[]) {
    const result = investigate(files, today(mode), cache)
    const before = latest(mode)?.snapshot
    const snapshot: Snapshot = {
      ...result,
      mode,
      runId: randomUUID(),
      simulated: mode === 'demo' || !!options.boxDate,
      scannedAt: now().toISOString(),
      documentCount: files.length,
      changes: diff(result.cards, before),
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('INSERT INTO snapshots(mode,payload,inventory) VALUES(?,?,?)').run(
        mode,
        JSON.stringify(snapshot),
        JSON.stringify(inventory(files)),
      )
      db.prepare(
        'DELETE FROM snapshots WHERE mode=? AND seq NOT IN (SELECT seq FROM snapshots WHERE mode=? ORDER BY seq DESC LIMIT 2)',
      ).run(mode, mode)
      db.prepare('DELETE FROM failures WHERE mode=?').run(mode)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    return view(mode)
  }
  function demo(proof: boolean) {
    return publish('demo', load('initial').concat(proof ? load('added') : []))
  }
  if (!latest('demo')) demo(false)
  async function refresh(mode: Mode, proof = false) {
    if (mode === 'demo') return demo(proof)
    if (!options.box) throw new Problem(409, 'Box is not configured.')
    const pending = running.get(mode)
    if (pending) return pending
    const read = options.box
    failure(mode, 'The last scan was interrupted. Refresh to verify the documents.')
    const request = Promise.resolve().then(async () => {
      try {
        return publish(mode, await read())
      } catch (error) {
        failure(
          mode,
          error instanceof BoxError
            ? 'Box could not verify the complete folder. Check access and refresh.'
            : 'Could not verify all documents. Check receipt, delivery and policy formats, then refresh.',
        )
        return view(mode)
      } finally {
        running.delete(mode)
      }
    })
    running.set(mode, request)
    return request
  }
  async function prepare(mode: Mode, runId: string, id: string) {
    const ensureFresh = () => {
      const data = view(mode)
      if (running.has(mode) || data.stale || runId !== data.runId)
        throw new Problem(409, 'Refresh before drafting. The scan is out of date.')
      const card = data.cards.find((c) => c.id === id)
      if (!card) throw new Problem(404, 'Order not found.')
      if (!['today', 'open'].includes(card.status))
        throw new Problem(409, 'This order needs review or is outside its return window.')
      return card
    }
    ensureFresh()
    if (mode === 'box' && options.box) {
      const previous = latest(mode)!
      let match = false
      try {
        match = previous.inventory === JSON.stringify(inventory(await options.box()))
      } catch {}
      if (!match && latest(mode)?.snapshot.runId === runId)
        failure(mode, 'Box documents changed or could not be verified. Refresh before drafting.')
    }
    return draft(ensureFresh())
  }
  return { refresh, view, prepare, close: () => db.close() }
}
