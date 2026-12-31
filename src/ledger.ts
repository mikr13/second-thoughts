import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { Problem } from './agent.ts'
import { digest } from './proof.ts'
import { gmailToken } from './oauth.ts'
import { GmailError, readGmail } from './gmail.ts'
import { parseMerchant } from './merchants.ts'
import { lifecycle, purchaseId } from './lifecycle.ts'
import { invalid, manual } from './manual.ts'
import { samples } from './samples.ts'
import { track } from './tracking.ts'
import { reminderFile } from './reminders.ts'
import type { Fact, Purchase, Workspace, Action } from './purchases.ts'

export type LedgerOptions = {
  database: string
  now?: () => Date
  timezone?: string
  gmail?: () => Promise<string>
  easyPostKey?: string
  request?: typeof fetch
}
export function localSettings(): LedgerOptions {
  const grant = process.env.GMAIL_GRANT_FILE || '.data/gmail-grant.json'
  const token = process.env.GMAIL_ACCESS_TOKEN
  return {
    database: '.data/purchases.sqlite',
    timezone: process.env.STORE_TIMEZONE,
    gmail: token ? async () => token : existsSync(grant) ? gmailToken(grant) : undefined,
    easyPostKey: process.env.EASYPOST_API_KEY,
  }
}

// Two isolated, bounded ledgers. A revision is replaced in one SQLite write after
// network I/O succeeds. No raw messages, file bytes or OAuth material are stored.
type State = {
  revision: string
  facts: Fact[]
  trackers: Record<string, string>
  removed: Record<string, string>
  dismissed: Record<string, true>
  lastSync?: string
  continuation?: { before: string; pageToken: string }
}
function initial(sample: boolean): State {
  return { revision: randomUUID(), facts: sample ? samples() : [], trackers: {}, removed: {}, dismissed: {} }
}

const shipment = (item: Purchase | Fact) => digest(JSON.stringify([item.merchant, item.order, item.tracking]))
const registration = (item: Purchase | Fact) =>
  digest(JSON.stringify([shipment(item), item.carrier?.toLowerCase().replace(/[ _.-]/g, '')]))
const orderKey = (item: Purchase | Fact) => digest(JSON.stringify([item.merchant, item.order]))
const stale = () => new Problem(409, 'Purchases changed. Refresh and try again.')
function identity(f: Fact) {
  const { at, ...content } = f
  return digest(JSON.stringify(content))
}

function append(state: State, events: Fact[]) {
  const known = new Set(state.facts.map(identity))
  let count = 0
  for (const event of events) {
    if (event.source === 'gmail' && !event.item && state.dismissed[identity(event)]) continue
    const id = event.item && purchaseId(event)
    if (id && state.removed[id]) {
      if (event.source === 'gmail') continue
      delete state.removed[id]
    }
    const key = identity(event)
    if (event.source === 'carrier') {
      const last = state.facts.findLast(
        (f) => f.source === 'carrier' && registration(f) === registration(event),
      )
      if (last && identity(last) === key) continue
    } else if (event.source !== 'manual' && known.has(key)) continue
    known.add(key)
    state.facts.push(event)
    count++
  }
  return count
}

function forget(state: State, item: Purchase, view: Workspace) {
  const order = orderKey(item)
  const others = view.items.filter((other) => other.id !== item.id && orderKey(other) === order)
  state.removed[item.id] = order
  state.facts = state.facts.filter((f) => {
    if (orderKey(f) !== order) return true
    if (f.item) return purchaseId(f) !== item.id
    // Don't let a formerly ambiguous notice silently attach to a surviving sibling.
    return (
      !!f.tracking &&
      others.some((sibling) => sibling.tracking === f.tracking && sibling.evidence.includes(f))
    )
  })
  const used = new Set(state.facts.filter((f) => f.tracking).map(registration))
  for (const key of Object.keys(state.trackers)) if (!used.has(key)) delete state.trackers[key]
}

export function createLedger(options: LedgerOptions) {
  const db = new DatabaseSync(options.database)
  const timezone = options.timezone ?? 'America/Los_Angeles'
  const clock = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone })
  const now = options.now ?? (() => new Date())
  const busy = new Set<boolean>()
  db.exec(
    'PRAGMA secure_delete=ON; PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS ledgers(sample INTEGER PRIMARY KEY,revision TEXT NOT NULL,payload TEXT NOT NULL)',
  )
  function read(sample: boolean): State {
    const row = db.prepare('SELECT payload FROM ledgers WHERE sample=?').get(Number(sample))
    if (row) return { dismissed: {}, ...JSON.parse(String(row.payload)) }
    const state = initial(sample)
    db.prepare('INSERT OR IGNORE INTO ledgers VALUES(?,?,?)').run(
      Number(sample),
      state.revision,
      JSON.stringify(state),
    )
    return read(sample)
  }
  function snapshot(state: State, sample: boolean): Workspace {
    const today = sample ? '2026-12-31' : clock.format(now())
    const removedOrders = new Set(Object.values(state.removed))
    const activeShipments = new Set(state.facts.filter((line) => line.item && line.tracking).map(shipment))
    const facts = state.facts.filter(
      (f) => f.item || !removedOrders.has(orderKey(f)) || (f.tracking && activeShipments.has(shipment(f))),
    )
    const result = lifecycle(facts, today, timezone)
    const linked = new Set(result.items.flatMap((item) => item.evidence))
    const pending = state.facts.filter((f) => !linked.has(f))
    return {
      ...result,
      unmatched: pending.length,
      pending,
      today,
      timezone,
      sample,
      revision: state.revision,
      gmail: !sample && !!options.gmail,
      tracking: sample || !!options.easyPostKey,
      lastSync: state.lastSync,
      moreMail: !!state.continuation,
    }
  }
  const view = (sample: boolean) => snapshot(read(sample), sample)
  function calendar(sample: boolean, id: string, revision: string | null) {
    const data = view(sample)
    if (revision !== data.revision) throw stale()
    const item = data.items.find((item) => item.id === id)
    if (!item?.reminder) throw new Problem(404, 'No current reminder for this item.')
    return reminderFile(item, now(), sample)
  }

  function importEvidence(state: State, events: Fact[]) {
    // Providers often report the same instant in UTC and with a local offset.
    // Use the delivery timezone for UTC dates, retaining the original proof.
    for (const f of events) {
      if (f.deliveredAt && /(?:Z|[+-]00:00)$/.test(f.deliveredAt))
        f.delivered = clock.format(new Date(f.deliveredAt))
    }
    return append(state, events)
  }

  async function gmail(state: State, at: string) {
    if (!options.gmail) throw new Problem(409, 'Connect read-only Gmail first.')
    try {
      // Allow delayed delivery and messages generated during the previous fetch.
      const page = state.continuation ?? { before: at }
      const start = state.lastSync
        ? Date.parse(state.lastSync) - 3600000
        : Date.parse(page.before) - 90 * 86400000
      const after = new Date(start).toISOString()
      const token = await options.gmail()
      const batch = await readGmail(token, options.request, after, page).catch(async (error) => {
        // Expired page tokens can be replayed safely from the start of this same range.
        if (state.continuation && error instanceof GmailError && error.message === 'gmail_http_400')
          return readGmail(token, options.request, after, { before: page.before })
        throw error
      })
      if (batch.truncated && !batch.continuation) throw Error('Incomplete Gmail page')
      const count = importEvidence(state, batch.events)
      if (batch.continuation) state.continuation = { before: page.before, pageToken: batch.continuation }
      else {
        delete state.continuation
        state.lastSync = page.before
      }
      return [
        count + ' new records from ' + batch.scanned + ' emails.',
        batch.skipped ? batch.skipped + ' skipped.' : '',
      ]
        .filter(Boolean)
        .join(' ')
    } catch {
      throw new Problem(502, 'Gmail sync failed. Check access and retry. Saved purchases are unchanged.')
    }
  }

  async function refreshTracking(state: State, item: Purchase, sample: boolean) {
    if (!item.tracking) invalid('Add a tracking number first.')
    if (sample) {
      if (item.tracking !== '1Z0000000000000000') invalid('Use the USB-C hub for the sample delivery.')
      append(state, [
        {
          source: 'sample',
          merchant: item.merchant,
          order: item.order,
          item: item.item,
          tracking: item.tracking,
          shipping: 'delivered',
          delivered: '2026-12-31',
          deliveredAt: '2026-12-31T11:24:00-08:00',
          at: '2026-12-31T19:24:00Z',
          quote: 'UPS · Delivered December 31, 2026 at 11:24 AM PST',
        },
      ])
      return 'Sample delivery confirmed.'
    }
    if (!options.easyPostKey) throw new Problem(409, 'Configure EasyPost to check this shipment.')
    const key = registration(item)
    try {
      const { fact, trackerId } = await track(
        item,
        {
          apiKey: options.easyPostKey,
          trackerId: state.trackers[key],
          timezone,
          now: now(),
        },
        options.request,
      )
      state.trackers[registration(fact)] = trackerId
      append(state, [fact])
      return 'Shipment checked.'
    } catch {
      throw new Problem(
        502,
        'No verified carrier update. Check the tracking number or import a delivery notice.',
      )
    }
  }

  async function change(input: Record<string, unknown>): Promise<Workspace> {
    const { sample, revision } = input
    if (typeof sample !== 'boolean' || typeof revision !== 'string') invalid()
    const action = input as unknown as Action
    const keys: Record<Action['action'], string[]> = {
      import: ['text', 'source'],
      add: ['fact'],
      update: ['fact', 'id'],
      remove: ['id'],
      track: ['id'],
      gmail: [],
      reset: [],
      dismiss: ['index'],
    }
    if (
      typeof action.action !== 'string' ||
      !Object.hasOwn(keys, action.action) ||
      Object.keys(input).some(
        (key) => !['action', 'sample', 'revision', ...keys[action.action]].includes(key),
      )
    )
      invalid()
    if (busy.has(sample)) throw stale()
    let state = read(sample)
    if (state.revision !== revision) throw stale()
    const current = snapshot(state, sample)
    const at = sample ? '2026-12-31T21:00:00Z' : now().toISOString()
    function selected() {
      const item = current.items.find((i) => i.id === input.id)
      if (!item) throw new Problem(404, 'Purchase not found.')
      return item
    }
    busy.add(sample)
    try {
      let message: string | undefined
      switch (action.action) {
        case 'reset':
          if (!sample) invalid()
          state = initial(true)
          break
        case 'import': {
          const { text, source } = action
          if (
            typeof text !== 'string' ||
            !['text', 'pdf', 'image'].includes(source) ||
            !text.trim() ||
            text.includes('\0')
          )
            invalid()
          if (Buffer.byteLength(text) > 65536) throw new Problem(413, 'Choose up to 64 KB of receipt text.')
          const events = parseMerchant({ text, source, at })
          if (!events.length)
            invalid(
              'No clear match. Include one store, order number and item or delivery details, or add it by hand.',
            )
          const added = importEvidence(state, events)
          message = !added
            ? 'Already imported.'
            : !events.some((f) => f.item)
              ? 'Order update saved.'
              : 'Receipt saved.'
          break
        }
        case 'add':
        case 'update': {
          const item = action.action === 'update' ? selected() : undefined
          const fact = manual(action.fact, current.today, at, item)
          if (!item && current.items.some((i) => i.id === purchaseId(fact)))
            invalid('This item already exists. Update it instead.')
          append(state, [fact])
          break
        }
        case 'dismiss': {
          if (!Number.isInteger(action.index)) invalid()
          const pending = current.pending?.[action.index]
          if (!pending) invalid()
          if (pending.source === 'gmail') state.dismissed[identity(pending)] = true
          state.facts = state.facts.filter((f) => f !== pending)
          break
        }
        case 'remove':
          forget(state, selected(), current)
          break
        case 'gmail':
          if (sample) invalid()
          message = await gmail(state, at)
          break
        case 'track':
          message = await refreshTracking(state, selected(), sample)
          break
      }
      state.revision = randomUUID()
      const payload = JSON.stringify(state)
      if (state.facts.length > 3000 || Buffer.byteLength(payload) > 3000000)
        throw new Problem(413, 'Purchase storage is full. Remove older purchases before continuing.')
      const result = snapshot(state, sample)
      const write = db
        .prepare('UPDATE ledgers SET revision=?,payload=? WHERE sample=? AND revision=?')
        .run(state.revision, payload, Number(sample), revision)
      if (!write.changes) throw stale()
      return { ...result, message }
    } finally {
      busy.delete(sample)
    }
  }

  // An optional local job can refresh existing subscriptions. It never registers
  // a tracking number and cannot start the application or wake a remote Sprite.
  async function sync() {
    let data = view(false)
    const stats = { mail: false, shipments: 0, errors: 0 }
    if (options.gmail) {
      try {
        data = await change({ action: 'gmail', sample: false, revision: data.revision })
        stats.mail = true
      } catch {
        stats.errors++
      }
    }
    if (options.easyPostKey) {
      const state = read(false)
      const seen = new Set<string>()
      for (const item of data.items) {
        const key = registration(item)
        if (!item.tracking || item.delivered || item.step || seen.has(key) || !state.trackers[key]) continue
        seen.add(key)
        try {
          data = await change({ action: 'track', sample: false, revision: data.revision, id: item.id })
          stats.shipments++
        } catch {
          stats.errors++
        }
      }
    }
    return data.moreMail ? { ...stats, moreMail: true } : stats
  }
  return { view, change, calendar, sync, close: () => db.close() }
}
