import { useRef, useState } from 'react'
import { CalendarPlus, Copy, Pencil, Truck, Trash2, PackageCheck, Package, AlarmClock } from 'lucide-react'
import type { Purchase, Workspace } from '../purchases'
import { date, money } from './format'
import { steps } from './OrderForms'
import { calendar, tasks } from './Reminders'

const shipping = {
  ordered: 'Ordered',
  shipped: 'Shipped',
  in_transit: 'In transit',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  exception: 'Delivery issue',
}
const source = {
  text: 'Receipt text',
  gmail: 'Gmail',
  image: 'Screenshot',
  pdf: 'PDF',
  manual: 'Your update',
  carrier: 'Carrier',
  sample: 'Sample receipt',
}

export function Delivery({ item }: { item: Purchase }) {
  const Icon = item.delivered ? PackageCheck : item.shipping === 'ordered' ? Package : Truck
  return (
    <span className="delivery">
      <Icon />
      <span>
        {shipping[item.shipping]}
        {item.delivered ? (
          <small>{date(item.delivered)}</small>
        ) : (
          item.eta && <small>Est. {date(item.eta)}</small>
        )}
      </span>
    </span>
  )
}

function progress(item: Purchase) {
  if (
    item.step === 'received' &&
    item.cents !== undefined &&
    item.refundCents !== undefined &&
    item.refundCents < item.cents
  )
    return 'Partial refund'
  return item.step ? steps[item.step] : 'Returning'
}

export function Status({ item }: { item: Purchase }) {
  const label = {
    open: item.deadline ? 'Return by ' + date(item.deadline) : 'Open',
    today: 'Due today',
    review: 'Needs review',
    expired: 'Expired',
    excluded: 'Excluded',
    returning: progress(item),
    refunded: 'Refund received',
  }
  const urgent = item.reminder?.due && item.status !== 'today'
  return (
    <span className={'tag ' + item.status}>
      {item.status === 'today' && <AlarmClock />}
      {label[item.status]}
      {urgent && <span aria-label="Reminder due" className="alert-dot" />}
    </span>
  )
}

export function Identity({ item }: { item: Purchase }) {
  return (
    <span className="identity">
      <span aria-hidden="true" className={'stamp ' + item.merchant}>
        {item.merchant[0]}
      </span>
      <span>
        <span className="product">{item.item}</span>
        <span className="order">
          {item.merchant} · <span className="full-order">{item.order}</span>
          <span className="short-order">
            {item.order.length > 7 ? '…' + item.order.slice(-6) : item.order}
          </span>
        </span>
      </span>
    </span>
  )
}

function CopyRequest({ item }: { item: Purchase }) {
  const [status, setStatus] = useState<'copied' | 'manual'>()
  const text = useRef<HTMLTextAreaElement>(null)
  const follow = item.reminder?.kind === 'refund'
  if (!follow && item.status !== 'open' && item.status !== 'today') return null
  const identity = item.item + ' from ' + item.merchant + ' order ' + item.order
  const draft = follow
    ? 'Hello, could you confirm the refund status for ' +
      identity +
      '? Please let me know the amount and when to expect the credit. Thank you.'
    : 'Hello, I would like to return ' +
      identity +
      '.' +
      (item.delivered ? ' It was delivered on ' + date(item.delivered, true) + '.' : '') +
      ' Could you confirm eligibility and send the return instructions? Thank you.'
  async function copy() {
    try {
      await navigator.clipboard.writeText(draft)
      setStatus('copied')
    } catch {
      setStatus('manual')
      requestAnimationFrame(() => {
        text.current?.focus()
        text.current?.select()
      })
    }
  }
  return (
    <>
      <button className="primary" onClick={copy}>
        <Copy />
        {follow ? 'Copy follow-up' : 'Copy request'}
      </button>
      {status && (
        <small role="status">
          {status === 'manual' ? 'Copy the selected text on this device.' : 'Copied. Nothing was sent.'}
        </small>
      )}
      {status === 'manual' && <textarea ref={text} readOnly value={draft} aria-label="Message to copy" />}
    </>
  )
}

export function OrderDetail({
  data,
  item,
  open,
}: {
  data: Workspace
  item: Purchase
  open: (kind: 'edit' | 'remove' | 'track') => void
}) {
  return (
    <>
      <h2 id="order-title">{item.item}</h2>
      <small>
        {item.merchant} · {item.order}
        {item.cents !== undefined && ' · ' + money(item.cents)}
      </small>
      <Status item={item} />
      <p>{item.reason}</p>
      <dl className="order-facts">
        {item.purchased && (
          <>
            <dt>Purchased</dt>
            <dd>{date(item.purchased, true)}</dd>
          </>
        )}
        <dt>Shipment</dt>
        <dd>{shipping[item.shipping]}</dd>
        {item.eta && !item.delivered && (
          <>
            <dt>Est. arrival</dt>
            <dd>{date(item.eta, true)}</dd>
          </>
        )}
        {item.delivered && (
          <>
            <dt>Delivered</dt>
            <dd>
              {date(item.delivered, true)}
              {item.deliveredAt && (
                <small>
                  {new Date(item.deliveredAt).toLocaleString('en-US', {
                    timeZone: data.timezone,
                    month: 'short',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit',
                    timeZoneName: 'short',
                  })}
                </small>
              )}
            </dd>
          </>
        )}
        {item.tracking && (
          <>
            <dt>{item.carrier || 'Tracking'}</dt>
            <dd>{item.tracking}</dd>
          </>
        )}
        {item.deadline && (
          <>
            <dt>Return by</dt>
            <dd>{date(item.deadline, true)}</dd>
          </>
        )}
        {item.shipBy && (
          <>
            <dt>Ship back by</dt>
            <dd>{date(item.shipBy, true)}</dd>
          </>
        )}
        {item.step && (
          <>
            <dt>Progress</dt>
            <dd>{progress(item)}</dd>
          </>
        )}
        {item.refundCents !== undefined && (
          <>
            <dt>Refund</dt>
            <dd>{money(item.refundCents)}</dd>
          </>
        )}
        {item.refundBy && (
          <>
            <dt>Refund due</dt>
            <dd>{date(item.refundBy, true)}</dd>
          </>
        )}
      </dl>
      {item.reminder && (
        <a className="event-link" download href={calendar(data, item)}>
          <span>
            <b>Calendar reminder</b>
            <small>
              {tasks[item.reminder.kind]} · {date(item.reminder.date, true)}
            </small>
          </span>
          <CalendarPlus />
        </a>
      )}
      {item.tracking &&
      !item.delivered &&
      (/^TBA/i.test(item.tracking) || /^amazon/i.test(item.carrier ?? '')) ? (
        <small>For Amazon delivery, import the delivery email or enter the date from Your Orders.</small>
      ) : (
        item.tracking &&
        !item.delivered &&
        (!data.sample || item.tracking === '1Z0000000000000000') && (
          <button className="primary" onClick={() => open('track')}>
            <Truck />
            {data.sample ? 'Simulate delivery' : data.tracking ? 'Check tracking' : 'Tracking setup'}
          </button>
        )
      )}
      <CopyRequest item={item} />
      <button className="secondary" onClick={() => open('edit')}>
        <Pencil /> Update purchase
      </button>
      <h3>Evidence</h3>
      {item.evidence.map((fact, index) => (
        <details key={index} open={index === item.evidence.length - 1}>
          <summary>
            {source[fact.source]} {fact.at && <span>{date(fact.at.slice(0, 10), true)}</span>}
          </summary>
          <p className="excerpt">{fact.quote}</p>
        </details>
      ))}
      <button className="plain danger" onClick={() => open('remove')}>
        <Trash2 /> Remove purchase
      </button>
    </>
  )
}
