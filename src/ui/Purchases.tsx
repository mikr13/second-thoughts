import { useCallback, useEffect, useRef, useState } from 'react'
import { motion } from 'motion/react'
import { ArrowLeft, Bell, ChevronRight, Mail, Plus, RefreshCw, RotateCcw, Truck, X } from 'lucide-react'
import type { Action, Purchase, Workspace } from '../purchases'
import { date, money } from './format'
import { Hint, PanelOpen } from './Hint'
import { EditOrder, ImportOrder } from './OrderForms'
import { Delivery, Identity, OrderDetail, Status } from './OrderDetail'
import { Reminders, tasks, useAlerts } from './Reminders'
import './purchases.css'

type Panel = 'import' | 'manual' | 'gmail' | 'detail' | 'edit' | 'remove' | 'track' | 'reset' | 'reminders'
const filters = {
  All: (_: Purchase) => true,
  'On the way': (p: Purchase) => !p.delivered && !p.step,
  Returns: (p: Purchase) => ['today', 'open'].includes(p.status) || p.step === 'requested',
  Refunds: (p: Purchase) => !!p.step && p.step !== 'requested',
  Review: (p: Purchase) => p.status === 'review',
}

function Overview({
  data,
  next,
  view,
  samples,
  add,
}: {
  data: Workspace
  next?: Purchase
  view: (item: Purchase) => void
  samples: () => void
  add: () => void
}) {
  const reminder = next?.reminder
  const soon = reminder && (reminder.date === data.today ? 'today' : 'by ' + date(reminder.date))
  const title = reminder
    ? reminder.date < data.today
      ? reminder.kind === 'refund'
        ? 'Check your refund'
        : 'Ship-by date passed'
      : tasks[reminder.kind] + ' ' + soon
    : data.items.length
      ? 'No pending deadlines'
      : 'Track an order'
  return (
    <section className="ticket" aria-label="Purchase overview">
      <div>
        <p className="label">
          {data.sample ? 'Sample orders' : 'Today'} · {date(data.today, true)}
        </p>
        <strong>{title}</strong>
        {next ? (
          <button onClick={() => view(next)}>
            <span>{next.item}</span>
            {next.cents !== undefined && ' · ' + money(next.cents)}
            <ChevronRight />
          </button>
        ) : data.items.length || data.sample ? (
          <button onClick={add}>
            Add a receipt <ChevronRight />
          </button>
        ) : (
          <button onClick={samples}>
            Try sample orders <ChevronRight />
          </button>
        )}
      </div>
      <img src="/parcel.svg" alt="" />
    </section>
  )
}

function Confirmation({
  kind,
  item,
  data,
  submit,
}: {
  kind: Panel
  item?: Purchase
  data: Workspace
  submit: (action: Action) => void
}) {
  if (kind === 'gmail')
    return (
      <>
        <h2 id="order-title">{data.gmail ? 'Sync Gmail' : 'Gmail setup'}</h2>
        {data.gmail ? (
          <>
            <p>
              Read recent order updates from supported stores. Only matched purchase details and excerpts are
              saved here.
            </p>
            <button className="primary" onClick={() => submit({ action: 'gmail' })}>
              <Mail /> Sync now
            </button>
          </>
        ) : (
          <>
            <p>Run locally with a Google desktop OAuth client, then restart Second Thoughts.</p>
            <code>npm run gmail:connect -- /path/to/desktop-client.json</code>
            <small>Gmail access is read-only. You can also import individual emails as text.</small>
          </>
        )}
      </>
    )
  if (kind === 'reset')
    return (
      <>
        <h2 id="order-title">Reset sample orders?</h2>
        <p>Discard all changes to this sample set. Your purchases stay separate.</p>
        <button className="primary" onClick={() => submit({ action: 'reset' })}>
          Restore samples
        </button>
      </>
    )
  if (!item) return null
  if (kind === 'remove')
    return (
      <>
        <h2 id="order-title">Remove {item.item}?</h2>
        <p>
          This removes its saved details and reminders here. Imported calendar events stay on your devices.
        </p>
        <button className="primary" onClick={() => submit({ action: 'remove', id: item.id })}>
          Confirm removal
        </button>
      </>
    )
  if (kind === 'track')
    return (
      <>
        <h2 id="order-title">
          {data.sample ? 'Simulate delivery' : data.tracking ? 'Check tracking' : 'Tracking setup'}
        </h2>
        {data.tracking || data.sample ? (
          <>
            <p>
              {data.sample
                ? 'Apply a sample carrier update. No live request will be made.'
                : 'Share this tracking number and carrier with EasyPost. Registering a new shipment may incur a fee.'}
            </p>
            <code>
              {item.carrier} {item.tracking}
            </code>
            <button className="primary" onClick={() => submit({ action: 'track', id: item.id })}>
              <Truck />
              {data.sample ? 'Apply update' : 'Check with EasyPost'}
            </button>
          </>
        ) : (
          <p>
            Set <code>EASYPOST_API_KEY</code> on the server and restart to check a shipment. You can also add
            a delivery date manually.
          </p>
        )}
      </>
    )
}

export default function Purchases({ sample, switchSample }: { sample: boolean; switchSample: () => void }) {
  const [data, setData] = useState<Workspace>()
  const [filter, setFilter] = useState<keyof typeof filters>('All')
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [panel, setPanel] = useState<Panel>()
  const [id, setId] = useState<string>()
  const dialog = useRef<HTMLDialogElement>(null)
  const alerts = useAlerts(data)
  const request = useCallback(
    async (action?: Action, revision?: string) => {
      setBusy(true)
      setError('')
      try {
        const response = await fetch('/api/purchases' + (action ? '' : '?sample=' + Number(sample)), {
          signal: AbortSignal.timeout(60000),
          ...(action
            ? {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sample, revision, ...action }),
              }
            : {}),
        })
        if (!response.headers.get('content-type')?.includes('application/json'))
          throw Error('Connection interrupted. Refresh to try again.')
        const result = await response.json()
        if (!response.ok) throw Error(result.error || 'Could not check orders.')
        if (result.sample !== sample) throw Error('Unexpected workspace. Refresh to try again.')
        setData(result)
        if (action) {
          setFilter('All')
          if (action.action === 'update' || action.action === 'track') setPanel('detail')
          else dialog.current?.close()
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Check your connection and try again.')
      } finally {
        setBusy(false)
      }
    },
    [sample],
  )
  useEffect(() => {
    void request()
  }, [request])
  // Check the local clock only. A sleeping Sprite wakes on the first visible day change.
  const [observedDay, setObservedDay] = useState<string>()
  useEffect(() => {
    if (!data || sample || busy || panel) return
    const day = new Intl.DateTimeFormat('sv-SE', { timeZone: data.timezone })
    function check() {
      const current = day.format(new Date())
      if (document.visibilityState === 'visible' && current !== data!.today && current !== observedDay) {
        setObservedDay(current)
        void request()
      }
    }
    const timer = window.setInterval(check, 60000)
    document.addEventListener('visibilitychange', check)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [request, data, sample, busy, panel, observedDay])
  useEffect(() => {
    if (!panel || !dialog.current) return
    const d = dialog.current
    if (!d.open) d.showModal()
    d.scrollTo(0, 0)
    d.querySelector<HTMLElement>('#order-title')?.setAttribute('tabindex', '-1')
    d.querySelector<HTMLElement>('#order-title')?.focus()
  }, [panel])
  function open(kind: Panel) {
    setError('')
    setPanel(kind)
  }
  function view(item: Purchase) {
    setId(item.id)
    open('detail')
  }
  const item = data?.items.find((i) => i.id === id)
  const reminders =
    data?.items.filter((i) => i.reminder).sort((a, b) => a.reminder!.date.localeCompare(b.reminder!.date)) ??
    []
  const due = reminders.filter((i) => i.reminder!.due).length
  const visible = data?.items.filter(filters[filter]) ?? []
  const back =
    panel === 'manual' ? 'import' : ['track', 'remove', 'edit'].includes(panel ?? '') ? 'detail' : undefined
  const submit = (action: Action) => {
    if (!busy) void request(action, data?.revision)
  }
  return (
    <PanelOpen.Provider value={!!panel}>
      <main className="wrap purchases">
        {!panel && error && (
          <div id="orders-error" role="alert">
            {error}
          </div>
        )}
        {data && (
          <Overview
            data={data}
            next={reminders[0]}
            view={view}
            samples={switchSample}
            add={() => open('import')}
          />
        )}
        <section aria-labelledby="purchases-heading" aria-busy={busy}>
          <div className="controls">
            <h2 id="purchases-heading">{sample ? 'Sample orders' : 'My purchases'}</h2>
            {data && (
              <>
                <Hint text="Calendar reminders and desktop alerts">
                  <button
                    className="icon"
                    aria-label={due ? 'Reminders, ' + due + ' due' : 'Reminders'}
                    onClick={() => open('reminders')}
                    disabled={busy}
                  >
                    <Bell />
                    {due > 0 && <span className="bell-count">{due}</span>}
                  </button>
                </Hint>
                {!sample && (
                  <Hint text={data.gmail ? 'Read recent order emails' : 'How to connect Gmail'}>
                    <button className="icon" aria-label="Gmail" disabled={busy} onClick={() => open('gmail')}>
                      <Mail />
                    </button>
                  </Hint>
                )}
                <button className="primary" disabled={busy} onClick={() => open('import')}>
                  <Plus /> Add receipt
                </button>
              </>
            )}
          </div>
          {!panel && data?.message && (
            <p className="notice" role="status">
              {data.message}
            </p>
          )}
          {data?.moreMail && (
            <p className="notice">
              More order emails remain.{' '}
              <button className="plain" onClick={() => open('gmail')}>
                Continue Gmail sync
              </button>
            </p>
          )}
          {!!data?.unmatched && (
            <details className="pending">
              <summary>
                {data.unmatched} unmatched {data.unmatched === 1 ? 'update' : 'updates'}
              </summary>
              <p>Add the matching receipt or dismiss an unneeded update.</p>
              {data.pending?.map((fact, index) => (
                <div key={index}>
                  <span>
                    <b>
                      {fact.merchant} · {fact.order}
                    </b>
                    <small>{fact.quote}</small>
                  </span>
                  <button
                    disabled={busy}
                    className="plain"
                    onClick={() => submit({ action: 'dismiss', index })}
                  >
                    Dismiss
                  </button>
                </div>
              ))}
            </details>
          )}
          {data && data.items.length > 0 && (
            <>
              <div className="order-filters" role="group" aria-label="Filter purchases">
                {(Object.keys(filters) as (keyof typeof filters)[]).map((name) => (
                  <button key={name} aria-pressed={filter === name} onClick={() => setFilter(name)}>
                    {name}
                  </button>
                ))}
              </div>
              <div className="order-list">
                {visible.length ? (
                  visible.map((i) => (
                    <motion.button
                      layout="position"
                      key={i.id}
                      className="order-row"
                      onClick={() => view(i)}
                      disabled={busy}
                    >
                      <Identity item={i} />
                      <span className="price">{i.cents !== undefined ? money(i.cents) : '—'}</span>
                      <Delivery item={i} />
                      <Status item={i} />
                      <ChevronRight className="chevron" />
                    </motion.button>
                  ))
                ) : (
                  <p className="empty">No matching purchases.</p>
                )}
              </div>
            </>
          )}
          {data && !data.items.length && (
            <div className="getting-started">
              <button onClick={() => open('import')}>
                Import a US receipt <ChevronRight />
              </button>
              <p>Amazon · Walmart · eBay · Temu</p>
              <button onClick={() => open('manual')}>
                Add an item manually <ChevronRight />
              </button>
            </div>
          )}
          <footer>
            <div role="status">
              <Hint text="Reload saved purchases">
                <button
                  className="icon"
                  aria-label="Refresh purchases"
                  disabled={busy}
                  onClick={() => void request()}
                >
                  <RefreshCw className="rotate" />
                </button>
              </Hint>
              {busy ? (
                'Checking…'
              ) : sample ? (
                <button className="plain" onClick={() => open('reset')}>
                  <RotateCcw /> Reset samples
                </button>
              ) : data?.lastSync ? (
                'Gmail · ' + new Date(data.lastSync).toLocaleString()
              ) : (
                'US · USD'
              )}
            </div>
            {(sample || !!data?.items.length) && (
              <button className="plain" onClick={switchSample} disabled={busy}>
                {sample ? 'Back to my purchases' : 'Sample orders'}
                <ChevronRight />
              </button>
            )}
          </footer>
        </section>
        <dialog
          ref={dialog}
          aria-labelledby="order-title"
          onClose={(e) => {
            if (!e.currentTarget.open) {
              setPanel(undefined)
              setError('')
              setId(undefined)
            }
          }}
          onCancel={(e) => {
            if (busy) e.preventDefault()
          }}
          onClick={(e) => {
            if (
              !busy &&
              e.target === e.currentTarget &&
              e.clientX < e.currentTarget.getBoundingClientRect().left
            )
              e.currentTarget.close()
          }}
        >
          <div className="panel-top">
            {back && (
              <button className="icon" aria-label="Back" disabled={busy} onClick={() => open(back)}>
                <ArrowLeft />
              </button>
            )}
            <span className="label">{sample ? 'Sample orders' : 'My purchases'}</span>
            <button
              className="icon"
              aria-label="Close"
              disabled={busy}
              onClick={() => dialog.current?.close()}
            >
              <X />
            </button>
          </div>
          {busy && (
            <p role="status" className="progress">
              Checking…
            </p>
          )}
          {panel && data && (
            <fieldset disabled={busy}>
              {panel === 'import' ? (
                <ImportOrder
                  data={data}
                  submit={submit}
                  manual={() => open('manual')}
                  sync={() => open('gmail')}
                />
              ) : panel === 'manual' || panel === 'edit' ? (
                <EditOrder data={data} submit={submit} item={item} />
              ) : panel === 'detail' && item ? (
                <OrderDetail item={item} data={data} open={open} />
              ) : panel === 'reminders' ? (
                <Reminders data={data} list={reminders} alerts={alerts} />
              ) : (
                <Confirmation kind={panel} data={data} item={item} submit={submit} />
              )}
            </fieldset>
          )}
          {panel && error && <p role="alert">{error}</p>}
        </dialog>
      </main>
    </PanelOpen.Provider>
  )
}
