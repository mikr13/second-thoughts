import { useEffect, useRef, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import {
  AlarmClock,
  Archive,
  CalendarDays,
  Check,
  ChevronRight,
  CircleCheck,
  CircleHelp,
  CircleMinus,
  Cloud,
  Copy,
  FileCheck2,
  FileText,
  History,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanLine,
  ShoppingBag,
  X,
} from 'lucide-react'
import { CountingNumber } from '@/components/animate-ui/primitives/texts/counting-number'
import { TooltipProvider } from '@/components/animate-ui/primitives/radix/tooltip'
import { Hint, PanelOpen } from './Hint'
import Purchases from './Purchases'
import type { Card } from '../returns'
import './dashboard.css'
import { date, money } from './format'

type Mode = 'box' | 'demo'
type Scan = {
  mode: Mode
  boxEnabled: boolean
  proof: boolean
  runId: string
  today: string
  simulated: boolean
  scannedAt: string
  stale: boolean
  error?: string
  documentCount: number
  actionableCents: number
  cards: Card[]
  changes: { item: string; message: string }[]
}
type Panel = { kind: 'help' } | { kind: 'evidence' | 'draft'; card: Card }
const images = ['headphones', 'scarf', 'camera']
const eligible = (c: Card) => c.status === 'open' || c.status === 'today'
const needsProof = (c: Card) => c.status === 'review' && c.reason === 'Missing delivery date'

async function request<T>(path: string, data?: object): Promise<T> {
  const response = await fetch(path, {
    signal: AbortSignal.timeout(45000),
    ...(data
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
      : {}),
  })
  if (!response.headers.get('content-type')?.includes('application/json'))
    throw new Error('Connection interrupted. Refresh and try again.')
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || 'Unable to check purchases.')
  return result
}

function Item({ card, title = false }: { card: Card; title?: boolean }) {
  const image = card.item.toLowerCase()
  const Group = title ? 'div' : 'span'
  return (
    <Group className="identity">
      {images.includes(image) ? (
        <img alt="" className={'art ' + image} src={'/' + image + '.svg'} />
      ) : (
        <Package className="art" />
      )}
      <Group>
        {title ? <h2 id="panel-title">{card.item}</h2> : <span className="product">{card.item}</span>}
        <span className="order">
          {card.store} · {card.order}
        </span>
      </Group>
    </Group>
  )
}

function Tag({ card: c }: { card: Card }) {
  const label = {
    today: 'Due today',
    open: c.deadline ? 'By ' + date(c.deadline) : 'Open',
    review: needsProof(c) ? 'Needs proof' : 'Needs review',
    excluded: 'Excluded',
    expired: 'Expired',
  }
  const Icon = {
    today: AlarmClock,
    open: CircleCheck,
    review: ScanLine,
    excluded: CircleMinus,
    expired: Archive,
  }[c.status]
  return (
    <span className={'tag ' + c.status}>
      <Icon />
      {label[c.status]}
    </span>
  )
}

function Overview({ scan }: { scan?: Scan }) {
  const reduce = useReducedMotion()
  const active = scan?.cards.filter(eligible) ?? []
  const due = active.filter((c) => c.status === 'today')
  const cents = scan?.actionableCents ?? 0
  const count = active.length
  const headline = !scan
    ? 'Awaiting results'
    : scan.stale
      ? 'Refresh to verify your return windows'
      : due.length
        ? 'Request by today · ' + money(due.reduce((n, c) => n + c.cents, 0))
        : count === 0
          ? 'No open return windows'
          : count + ' ' + (count === 1 ? 'open return window' : 'open return windows')
  return (
    <section className="ticket" aria-label="Return overview">
      <div>
        <p className="label">Eligible purchase value</p>
        <strong id="amount" className={cents >= 100000 ? 'compact' : ''}>
          {!scan || scan.stale ? (
            '—'
          ) : cents % 100 || reduce || cents >= 100000 ? (
            money(cents)
          ) : (
            <>
              $
              <CountingNumber
                initiallyStable
                number={cents / 100}
                transition={{ stiffness: 160, damping: 26 }}
              />
              <small>.00</small>
            </>
          )}
        </strong>
        <p id="summary" role="status">
          {headline}
        </p>
      </div>
      <img alt="" src="/gifts.svg" />
    </section>
  )
}

function Draft({
  scan,
  card,
  refresh,
  onError,
}: {
  scan: Scan
  card: Card
  refresh: () => void
  onError: (message: string) => void
}) {
  const [draft, setDraft] = useState<string>()
  const [error, setError] = useState('')
  const [copy, setCopy] = useState<'ready' | 'done' | 'manual'>('ready')
  const text = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    let current = true
    request<{ draft: string }>('/api/returns/' + card.id + '/draft', {
      mode: scan.mode,
      runId: scan.runId,
    })
      .then((data) => {
        if (current) setDraft(data.draft)
      })
      .catch((err) => {
        if (current) {
          setError(err.message)
          onError(err.message)
        }
      })
    return () => {
      current = false
    }
  }, [card.id, scan.mode, scan.runId, onError])
  async function copyDraft() {
    try {
      await navigator.clipboard.writeText(draft ?? '')
      setCopy('done')
    } catch {
      text.current?.focus()
      text.current?.select()
      setCopy('manual')
    }
  }
  return (
    <>
      <h2 id="panel-title">Return request</h2>
      <p>
        {card.item} · {card.store} · {card.order}
      </p>
      {error || scan.stale ? (
        <>
          <p role="alert">{error || scan.error}</p>
          <button className="secondary" onClick={refresh}>
            Refresh
          </button>
        </>
      ) : draft === undefined ? (
        <p role="status">Checking the deadline…</p>
      ) : (
        <>
          <textarea
            aria-label="Draft request"
            value={draft}
            ref={text}
            onChange={(e) => {
              setDraft(e.target.value)
              setCopy('ready')
            }}
          />
          <button className="primary" disabled={!draft.trim()} onClick={copyDraft}>
            {copy === 'done' ? (
              <>
                <Check />
                Copied
              </>
            ) : (
              <>
                <Copy />
                Copy draft
              </>
            )}
          </button>
          <small role="status">
            {copy === 'manual'
              ? 'Text selected. Use your device’s Copy command.'
              : 'Nothing is sent. Edits stay here until you close this panel.'}
          </small>
        </>
      )}
    </>
  )
}

function Help({ purchases }: { purchases: boolean }) {
  return (
    <>
      <h2 id="panel-title">How it works</h2>
      {purchases && (
        <>
          <h3>Purchases</h3>
          <p>
            Import a US receipt or add an item by hand. Match shipping and refund updates by store, order and
            item. Open a purchase to see the source or correct a date.
          </p>
          <p>
            Check return terms with the seller. Calendar reminders are snapshots. Download again if a date
            changes.
          </p>
        </>
      )}
      <h3>Demo</h3>
      <p>
        Three fictional purchases on December 31, 2026. Add the camera’s delivery proof to find its deadline.
        Remove it to try again.
      </p>
      <h3>Box</h3>
      <p>
        Refresh reads the configured folder. The agent matches receipts, policies and delivery dates by store
        and order.
      </p>
      <h3>Eligible purchase value</h3>
      <p>
        The total paid for items still within their window to request a return. The store decides the refund.
      </p>
      <p>Open a purchase to check its sources or copy a draft. No requests are sent.</p>
    </>
  )
}

function Evidence({ card }: { card: Card }) {
  return (
    <>
      <Item card={card} title />
      <Tag card={card} />
      <h3>{card.reason}</h3>
      <p>{card.explanation}</p>
      <small>
        {money(card.cents)} · Purchased {date(card.purchased, true)}
        {card.delivered && ' · Delivered ' + date(card.delivered, true)}
      </small>
      <h3>Evidence</h3>
      {card.evidence.map((doc, i) => (
        <details key={i} open={doc.kind === 'Delivery' || (!card.delivered && doc.kind === 'Policy')}>
          <summary>
            {doc.kind}
            <span>{doc.id}</span>
          </summary>
          {doc.lines.map((line) => (
            <p key={line.number} className="line">
              <span>L{line.number}</span>
              {line.text}
            </p>
          ))}
        </details>
      ))}
    </>
  )
}

export default function Dashboard() {
  const [scan, setScan] = useState<Scan>()
  const [mode, setMode] = useState<Mode>('demo')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const [panel, setPanel] = useState<Panel>()
  const [online, setOnline] = useState(false)
  const [purchases, setPurchases] = useState(false)
  const [sample, setSample] = useState(false)
  function workspace(enabled: boolean, example = false) {
    setPurchases(enabled)
    setSample(example)
    const hash = enabled ? (example ? '#samples' : '#purchases') : ''
    history.replaceState(history.state, '', location.pathname + location.search + hash)
  }
  const dialog = useRef<HTMLDialogElement>(null)
  const sequence = useRef(0)
  async function load(target: Mode, proof?: boolean) {
    const id = ++sequence.current
    setMode(target)
    setBusy(true)
    setError('')
    try {
      const result =
        target === 'demo' && proof === undefined
          ? await request<Scan>('/api/returns?mode=demo')
          : await request<Scan>('/api/scans', target === 'demo' ? { mode: target, proof } : { mode: target })
      if (id === sequence.current) setScan(result)
    } catch (err) {
      if (id === sequence.current)
        setError(err instanceof Error ? err.message : 'Connection interrupted. Try again.')
    } finally {
      if (id === sequence.current) setBusy(false)
    }
  }
  useEffect(() => {
    if (location.protocol !== 'file:') {
      setOnline(true)
      setPurchases(['#samples', '#purchases'].includes(location.hash))
      setSample(location.hash === '#samples')
    }
    void load('demo')
    return () => {
      sequence.current++
    }
  }, [])
  const current = scan?.mode === mode ? scan : undefined
  // Mark old Box results stale in the browser without polling the Sprite.
  useEffect(() => {
    if (current?.mode !== 'box' || current.stale) return
    const timer = window.setTimeout(
      () => {
        setScan((previous) =>
          previous?.runId === current.runId
            ? { ...current, stale: true, error: 'Refresh to check current return windows.' }
            : previous,
        )
      },
      Math.max(0, Date.parse(current.scannedAt) + 15 * 60 * 1000 - Date.now()),
    )
    return () => window.clearTimeout(timer)
  }, [current])
  const stale = !!(current?.stale || error)
  function open(next: Panel) {
    setPanel(next)
    if (!dialog.current?.open) dialog.current?.showModal()
    dialog.current?.scrollTo(0, 0)
  }
  function refresh() {
    dialog.current?.close()
    void load(mode, current?.proof)
  }
  function action(card: Card) {
    if (!current || stale) return null
    if (eligible(card))
      return (
        <button
          className={card.status === 'today' ? 'primary' : 'secondary'}
          disabled={busy}
          onClick={() => open({ kind: 'draft', card })}
        >
          <FileText />
          Create draft
        </button>
      )
    if (mode === 'demo' && needsProof(card))
      return (
        <button
          className="primary"
          disabled={busy}
          onClick={() => {
            dialog.current?.close()
            void load('demo', true)
          }}
        >
          <Plus />
          Add delivery proof
        </button>
      )
    return null
  }
  return (
    <TooltipProvider delayDuration={320}>
      <PanelOpen.Provider value={!!panel}>
        <header>
          <div className="wrap bar">
            <h1>
              <img alt="" src="/mark.svg" />
              Second Thoughts
            </h1>
            <nav aria-label="Purchase source">
              {(['demo', 'box'] as const).map((value) => (
                <Hint
                  key={value}
                  text={
                    value === 'demo'
                      ? 'Try a fictional return'
                      : scan?.boxEnabled
                        ? 'Scan your Box folder'
                        : 'Box requires a connected server'
                  }
                >
                  <button
                    aria-pressed={!purchases && value === mode}
                    aria-disabled={value === 'box' && scan?.boxEnabled === false}
                    disabled={busy}
                    onClick={() => {
                      if ((mode !== value || purchases) && (value === 'demo' || scan?.boxEnabled !== false)) {
                        if (purchases) workspace(false)
                        void load(value)
                      }
                    }}
                  >
                    {!purchases && mode === value && (
                      <motion.span
                        layoutId="selected-source"
                        className="selection"
                        transition={{ type: 'spring', stiffness: 450, damping: 36 }}
                      />
                    )}
                    {value === 'demo' ? (
                      <>
                        <Package />
                        Demo
                      </>
                    ) : (
                      <>
                        <Cloud />
                        Box
                      </>
                    )}
                  </button>
                </Hint>
              ))}
              {online && (
                <Hint text="Import orders and track deliveries, returns and refunds">
                  <button
                    aria-pressed={purchases}
                    disabled={busy}
                    onClick={() => {
                      if (!purchases) workspace(true)
                    }}
                  >
                    {purchases && (
                      <motion.span
                        layoutId="selected-source"
                        className="selection"
                        transition={{ type: 'spring', stiffness: 450, damping: 36 }}
                      />
                    )}
                    <ShoppingBag />
                    Purchases
                  </button>
                </Hint>
              )}
            </nav>
            <Hint text="How it works">
              <button className="icon help" aria-label="How it works" onClick={() => open({ kind: 'help' })}>
                <CircleHelp />
              </button>
            </Hint>
          </div>
        </header>
        {purchases && (
          <Purchases key={String(sample)} sample={sample} switchSample={() => workspace(true, !sample)} />
        )}
        <main className="wrap" hidden={purchases}>
          {(error || current?.error) && (
            <div id="error" role="alert">
              {error || current?.error}
            </div>
          )}
          <Overview scan={error && current ? { ...current, stale: true } : current} />
          <section aria-labelledby="title" aria-busy={busy}>
            <div className="controls">
              <h2 id="title">Purchases</h2>
              {current && <span id="count">{current.cards.length}</span>}
              <p id="clock">
                {current && (
                  <>
                    <CalendarDays />
                    {current.simulated ? 'Simulated date' : 'Today'}
                    <time dateTime={current.today}>{date(current.today, true)}</time>
                  </>
                )}
              </p>
              <Hint text={mode === 'demo' ? 'Recheck demo files' : 'Refresh from Box'}>
                <button className="icon" id="refresh" aria-label="Refresh" onClick={refresh} disabled={busy}>
                  <RefreshCw />
                </button>
              </Hint>
            </div>
            {current && (
              <>
                {!!current.changes.length && (mode === 'box' || current.proof) && !stale && (
                  <div id="changes" role="status">
                    <History />
                    <div>
                      {current.changes.map((c, i) => (
                        <p key={i}>
                          <b>{c.item}</b> · {c.message}
                        </p>
                      ))}
                    </div>
                  </div>
                )}
                <div id="list">
                  {current.cards.length === 0 && <p className="empty">No receipts found in this folder.</p>}
                  {current.cards.map((card) => (
                    <motion.div
                      className="row"
                      layout="position"
                      key={card.id}
                      transition={{ type: 'spring', stiffness: 300, damping: 32 }}
                    >
                      <Hint text="View evidence">
                        <button
                          className="details"
                          disabled={busy}
                          onClick={() => open({ kind: 'evidence', card })}
                        >
                          <span className="visually-hidden">View evidence for </span>
                          <Item card={card} />
                          <span className="price">{money(card.cents)}</span>
                          <span className="state">
                            <Tag card={card} />
                            <span className="reason">{card.reason}</span>
                          </span>
                        </button>
                      </Hint>
                      {action(card) ?? (
                        <button
                          className="plain"
                          disabled={busy}
                          onClick={() => open({ kind: 'evidence', card })}
                        >
                          See why
                        </button>
                      )}
                      <button
                        className="arrow"
                        disabled={busy}
                        tabIndex={-1}
                        aria-label={'Details for ' + card.item}
                        onClick={() => open({ kind: 'evidence', card })}
                      >
                        <ChevronRight />
                      </button>
                    </motion.div>
                  ))}
                </div>
              </>
            )}
            <footer>
              <p id="scan" role="status">
                {busy
                  ? mode === 'box'
                    ? 'Checking Box…'
                    : 'Checking demo files…'
                  : current && (
                      <>
                        <FileCheck2 />
                        {stale ? 'Last scan' : current.documentCount + ' documents checked'} ·{' '}
                        {new Date(current.scannedAt).toLocaleTimeString([], {
                          hour: 'numeric',
                          minute: '2-digit',
                        })}
                      </>
                    )}
              </p>
              {current?.proof && mode === 'demo' && (
                <button
                  id="remove"
                  className="plain"
                  disabled={busy}
                  onClick={() => void load('demo', false)}
                >
                  <RotateCcw />
                  Remove delivery proof
                </button>
              )}
            </footer>
          </section>
        </main>
        <dialog
          ref={dialog}
          aria-labelledby="panel-title"
          onClose={(e) => {
            if (!e.currentTarget.open) setPanel(undefined)
          }}
          onKeyDownCapture={(e) => {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              e.currentTarget.close()
            }
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget && e.clientX < e.currentTarget.getBoundingClientRect().left)
              e.currentTarget.close()
          }}
        >
          <div className="panel-top">
            <span className="label">
              {panel?.kind === 'evidence'
                ? 'Purchase details'
                : panel?.kind === 'draft'
                  ? 'Draft'
                  : 'Second Thoughts'}
            </span>
            <button className="icon" aria-label="Close" onClick={() => dialog.current?.close()}>
              <X />
            </button>
          </div>
          {panel?.kind === 'help' && <Help purchases={online} />}
          {panel?.kind === 'evidence' && (
            <>
              <Evidence card={panel.card} />
              {action(panel.card)}
            </>
          )}
          {panel?.kind === 'draft' && current && (
            <Draft scan={current} card={panel.card} refresh={refresh} onError={setError} />
          )}
        </dialog>
      </PanelOpen.Provider>
    </TooltipProvider>
  )
}
