import { useEffect, useState } from 'react'
import { CalendarPlus, Bell } from 'lucide-react'
import type { Purchase, Workspace } from '../purchases'
import { date } from './format'

export const tasks = { return: 'Request return', ship: 'Ship back', refund: 'Check refund' }

export function calendar(data: Workspace, item: Purchase) {
  const params = new URLSearchParams({ sample: data.sample ? '1' : '0', revision: data.revision })
  return '/api/purchases/' + encodeURIComponent(item.id) + '/reminder.ics?' + params
}

const preference = 'st.desktopenabled'
export function useAlerts(data?: Workspace) {
  const [enabled, setEnabled] = useState(false)
  const [error, setError] = useState('')
  const available = typeof window !== 'undefined' && window.isSecureContext && 'Notification' in window
  useEffect(() => {
    try {
      setEnabled(
        available && Notification.permission === 'granted' && sessionStorage.getItem(preference) === '1',
      )
    } catch {
      /* Storage can be disabled. Calendar downloads still work. */
    }
  }, [available])
  useEffect(() => {
    if (!data || data.sample || !enabled) return
    try {
      const pending = data.items
        .filter((i) => i.reminder?.due)
        .map((i) => ['st.notified', i.id, i.reminder!.kind, i.reminder!.date].join('.'))
        .filter((key) => !sessionStorage.getItem(key))
      if (!pending.length) return
      new Notification('Second Thoughts', {
        body: 'You have upcoming purchase reminders.',
        tag: 'second-thoughts',
      })
      for (const key of pending) sessionStorage.setItem(key, '1')
    } catch {
      setError('This browser could not show alerts. Use a calendar reminder instead.')
      setEnabled(false)
    }
  }, [enabled, data])
  async function toggle() {
    try {
      if (!enabled && (await Notification.requestPermission()) !== 'granted') {
        setError('Alerts require browser permission. You can still use calendar reminders.')
        return
      }
      sessionStorage.setItem(preference, enabled ? '0' : '1')
      setEnabled(!enabled)
      setError('')
    } catch {
      setError('This browser could not save the alert setting.')
    }
  }
  return { available, enabled, toggle, error }
}

export function Reminders({
  data,
  list,
  alerts,
}: {
  data: Workspace
  list: Purchase[]
  alerts: ReturnType<typeof useAlerts>
}) {
  return (
    <>
      <h2 id="order-title">Reminders</h2>
      {list.length ? (
        <>
          <p>Download individual calendar reminders. Replace an old event if its date changes.</p>
          {list.map((i) => (
            <a className="event-link" download href={calendar(data, i)} key={i.id}>
              <span>
                <b>{i.item}</b>
                <small>
                  {tasks[i.reminder!.kind]} · {date(i.reminder!.date, true)}
                </small>
              </span>
              <CalendarPlus aria-label="Download calendar reminder" />
            </a>
          ))}
        </>
      ) : (
        <p>Return dates, ship-back deadlines and refund checks will appear here.</p>
      )}
      {!data.sample && alerts.available && (
        <>
          <button className="secondary" aria-pressed={alerts.enabled} onClick={alerts.toggle}>
            <Bell /> {alerts.enabled ? 'Turn off desktop alerts' : 'Enable desktop alerts'}
          </button>
          <small>
            Only while Purchases is open in this tab. Return and shipping reminders appear up to three days
            ahead.
          </small>
          {alerts.error && <p role="alert">{alerts.error}</p>}
        </>
      )}
    </>
  )
}
