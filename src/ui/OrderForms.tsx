import { useRef, useState, type FormEvent } from 'react'
import { FileUp, Mail, PenLine, Save } from 'lucide-react'
import { merchants, type Action, type Purchase, type Workspace } from '../purchases'
import { extractReceipt } from '../extract'

type Props = { data: Workspace; submit: (action: Action) => void }
const receiptExample = `Amazon
Order #111-1111111-1111111
Item: Linen scarf
Price: $35.00
Return by: 2027-01-05`

export function ImportOrder({
  data,
  submit,
  manual,
  sync,
}: Props & { manual: () => void; sync: () => void }) {
  const file = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [source, setSource] = useState<'pdf' | 'image' | 'text'>('text')
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  async function read(selected: File) {
    setReading(true)
    setError('')
    setText('')
    setSource('text')
    try {
      const result = await extractReceipt(selected)
      setText(result.text)
      setSource(result.source)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to read receipt. Try pasting the text instead.')
    } finally {
      setReading(false)
    }
  }
  return (
    <>
      <h2 id="order-title">Add a receipt</h2>
      <p>US orders and updates from Amazon, Walmart, eBay and Temu.</p>
      <input
        ref={file}
        type="file"
        aria-label="Receipt file"
        hidden
        accept=".pdf,.png,.jpg,.jpeg,.txt"
        onChange={(e) => {
          const selected = e.target.files?.[0]
          if (selected) void read(selected)
          e.target.value = ''
        }}
      />
      <button type="button" className="upload-slip" disabled={reading} onClick={() => file.current?.click()}>
        <FileUp />
        <span>{reading ? 'Reading on this device…' : 'Choose a receipt or screenshot'}</span>
        <span>TXT, PDF, PNG or JPG · Up to 8 MB</span>
      </button>
      {error && <p role="alert">{error}</p>}
      <label htmlFor="order-text">{text ? 'Review the text' : 'Or paste the order email'}</label>
      <textarea
        id="order-text"
        placeholder={receiptExample}
        value={text}
        disabled={reading}
        onChange={(e) => setText(e.target.value)}
      />
      <small>Check dates and remove personal details. Only the text above goes to your private server.</small>
      <button
        className="primary"
        disabled={reading || !text.trim()}
        onClick={() => submit({ action: 'import', text, source })}
      >
        Import text
      </button>
      <button className="secondary" onClick={manual}>
        <PenLine /> Add manually
      </button>
      {!data.sample && (
        <button className="secondary" onClick={sync}>
          <Mail />
          {data.gmail ? 'Sync Gmail' : 'Gmail setup'}
        </button>
      )}
    </>
  )
}

export const steps = {
  requested: 'Return requested',
  sent: 'Return sent',
  issued: 'Refund issued',
  received: 'Refund received',
}

const dollars = (cents?: number) => (cents === undefined ? '' : (cents / 100).toFixed(2))

export function EditOrder({ data, submit, item }: Props & { item?: Purchase }) {
  const [error, setError] = useState('')
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fact: Record<string, string | number | boolean> = {}
    for (const [key, value] of new FormData(event.currentTarget)) {
      if (typeof value !== 'string' || !value.trim()) continue
      const normalized =
        key === 'cents' || key === 'refundCents'
          ? Math.round(Number(value) * 100)
          : key === 'days'
            ? Number(value)
            : key === 'finalSale'
              ? value === 'yes'
              : value.trim()
      if (item && item[key as keyof Purchase] === normalized) continue
      fact[key] = normalized
    }
    if (!!fact.anchor !== !!fact.days) {
      setError('Choose both the number of days and when the return period starts.')
      return
    }
    if (!Object.keys(fact).length) {
      setError('Enter a change. Blank fields leave existing details in place.')
      return
    }
    submit(item ? { action: 'update', id: item.id, fact } : { action: 'add', fact })
  }
  return (
    <form onSubmit={save} autoComplete="off">
      <h2 id="order-title">{item ? 'Update purchase' : 'New purchase'}</h2>
      {item && (
        <p>
          {item.item} · {item.merchant} · {item.order}
        </p>
      )}
      <div className="order-fields">
        {!item && (
          <>
            <label>
              Store
              <select name="merchant">
                {merchants.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </label>
            <label>
              Order number
              <input required name="order" minLength={3} maxLength={64} />
            </label>
            <label className="wide">
              Item
              <input required name="item" maxLength={160} />
            </label>
          </>
        )}
        <label>
          Price ($)
          <input
            name="cents"
            type="number"
            inputMode="decimal"
            step=".01"
            min="0"
            defaultValue={dollars(item?.cents)}
          />
        </label>
        <label>
          Purchased
          <input type="date" name="purchased" max={data.today} defaultValue={item?.purchased} />
        </label>
        <label>
          Delivered
          <input type="date" name="delivered" max={data.today} defaultValue={item?.delivered} />
        </label>
        <label>
          Return by
          <input type="date" name="deadline" defaultValue={item?.deadline} />
        </label>
      </div>
      <details open={!!item?.tracking}>
        <summary>Shipment</summary>
        <div className="order-fields">
          <label className="wide">
            Tracking number
            <input name="tracking" minLength={6} maxLength={50} defaultValue={item?.tracking} />
          </label>
          <label>
            Carrier
            <input name="carrier" maxLength={40} defaultValue={item?.carrier} />
          </label>
          <label>
            Estimated arrival
            <input type="date" name="eta" defaultValue={item?.eta} />
          </label>
        </div>
      </details>
      <details>
        <summary>Return terms</summary>
        <div className="order-fields">
          <label>
            Window (days)
            <input type="number" name="days" min={1} max={365} step={1} />
          </label>
          <label>
            Starts after
            <select name="anchor">
              <option value="">Choose</option>
              <option value="purchase">Purchase</option>
              <option value="delivery">Delivery</option>
            </select>
          </label>
          <label className="wide">
            Final sale
            <select name="finalSale">
              <option value="">Unspecified</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </label>
        </div>
        <small>An exact return date takes priority over a window.</small>
      </details>
      <details open={!!item?.step}>
        <summary>Return and refund</summary>
        <div className="order-fields">
          <label>
            Progress
            <select name="step" defaultValue={item?.step}>
              <option value="">No change</option>
              {Object.entries(steps).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Ship back by
            <input type="date" name="shipBy" defaultValue={item?.shipBy} />
          </label>
          <label>
            Refund ($)
            <input
              name="refundCents"
              type="number"
              inputMode="decimal"
              step=".01"
              min="0"
              defaultValue={dollars(item?.refundCents)}
            />
          </label>
          <label>
            Refund due
            <input type="date" name="refundBy" defaultValue={item?.refundBy} />
          </label>
        </div>
        <small>Use the latest confirmed step. Mark receipt only when the money arrives.</small>
      </details>
      {item && <small>Blank fields keep the existing details. Updates stay in your records.</small>}
      {error && <p role="alert">{error}</p>}
      <button className="primary" type="submit">
        <Save />
        {item ? 'Save changes' : 'Save purchase'}
      </button>
    </form>
  )
}
