import type { Fact, Purchase, Shipping } from './purchases.ts'

type TrackingOptions = {
  apiKey: string
  trackerId?: string
  timezone?: string
  now?: Date
  test?: boolean
}

export class TrackingError extends Error {}

const endpoint = 'https://api.easypost.com/v2/trackers'
const maxBytes = 512 * 1024
const trackerPattern = /^trk_[a-zA-Z0-9]{1,100}$/
const carrierPattern = /^[a-zA-Z][a-zA-Z0-9 _.-]{0,47}$/
const carrierKey = (carrier: string) => carrier.toLowerCase().replace(/[ _.-]/g, '')

function shipping(status: unknown, detail: unknown): Shipping | undefined {
  // EasyPost can create a tracker before the carrier has published its first scan.
  if (status === 'unknown') return undefined
  if (status === 'delivered') return 'delivered'
  if (
    ['return_to_sender', 'failure', 'cancelled', 'error'].includes(String(status)) ||
    ['delayed', 'delivery_exception', 'transit_exception', 'weather_delay', 'lost', 'damaged'].includes(
      String(detail),
    )
  )
    return 'exception'
  if (status === 'pre_transit') return 'shipped'
  if (status === 'in_transit' || status === 'available_for_pickup') return 'in_transit'
  if (status === 'out_for_delivery') return status
  throw new TrackingError('tracking_unknown')
}

function calendar(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false
  const d = new Date(value)
  return Number.isFinite(d.getTime()) && d.toISOString().startsWith(value)
}

function timestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
    calendar(value.slice(0, 10)) &&
    Number.isFinite(Date.parse(value))
  )
}

async function trackerResponse(res: Response) {
  if (![200, 201].includes(res.status) || !res.body || Number(res.headers.get('content-length')) > maxBytes) {
    await res.body?.cancel()
    throw new TrackingError('tracking_http_' + res.status)
  }
  let size = 0
  const data: Uint8Array[] = []
  for await (const chunk of res.body) {
    size += chunk.length
    if (size > maxBytes) throw new TrackingError('tracking_too_large')
    data.push(chunk)
  }
  return JSON.parse(Buffer.concat(data).toString('utf8'))
}

// A new tracker registers a code with EasyPost. Call only for a specific owner opt-in.
// Keep tracker IDs server-side. Follow-ups retrieve the existing tracker by ID.
export async function track(
  item: Purchase,
  { apiKey, trackerId, timezone = 'America/Los_Angeles', now = new Date(), test = false }: TrackingOptions,
  request: typeof fetch = fetch,
): Promise<{ fact: Fact; trackerId: string }> {
  const code = item.tracking?.toUpperCase()
  const carrier = item.carrier
  if (
    !apiKey ||
    !code ||
    !/^[A-Z0-9][A-Z0-9-]{4,63}$/.test(code) ||
    (trackerId !== undefined && !trackerPattern.test(trackerId)) ||
    (carrier !== undefined && !carrierPattern.test(carrier)) ||
    code.startsWith('TBA') ||
    (carrier && carrierKey(carrier).startsWith('amazon'))
  )
    throw new TrackingError('tracking_unsupported')

  try {
    const clock = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone })
    const response = await request(endpoint + (trackerId ? '/' + trackerId : ''), {
      method: trackerId ? 'GET' : 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(apiKey + ':').toString('base64'),
        'Content-Type': 'application/json',
      },
      ...(trackerId ? {} : { body: JSON.stringify({ tracker: { tracking_code: code, carrier } }) }),
      redirect: 'error',
      signal: AbortSignal.timeout(12_000),
    })
    const data = await trackerResponse(response)
    if (
      data?.object !== 'Tracker' ||
      data.mode !== (test ? 'test' : 'production') ||
      typeof data.id !== 'string' ||
      !trackerPattern.test(data.id) ||
      (trackerId && data.id !== trackerId) ||
      typeof data.tracking_code !== 'string' ||
      data.tracking_code.toUpperCase() !== code ||
      typeof data.carrier !== 'string' ||
      !carrierPattern.test(data.carrier) ||
      (carrier && carrierKey(data.carrier) !== carrierKey(carrier))
    )
      throw new TrackingError('tracking_mismatch')
    const state = shipping(data.status, data.status_detail)
    const fact: Fact = {
      merchant: item.merchant,
      order: item.order,
      tracking: code,
      carrier: data.carrier,
      source: 'carrier',
      at: now.toISOString(),
      shipping: state,
      quote: data.carrier + ' · ' + data.status.replaceAll('_', ' '),
    }
    if (state === 'delivered') {
      // updated_at, ETA and date of this poll are never delivery evidence.
      const arrivals = new Set<string>()
      for (const scan of data.tracking_details ?? []) {
        if (scan?.status !== 'delivered') continue
        if (!timestamp(scan.datetime) || Date.parse(scan.datetime) > now.getTime())
          throw new TrackingError('tracking_delivery')
        arrivals.add(scan.datetime)
      }
      if (arrivals.size !== 1) throw new TrackingError('tracking_delivery')
      const [datetime] = arrivals
      // EasyPost uses UTC when no local offset can be inferred from scan location.
      const delivered = /(?:Z|[+-]00:00)$/.test(datetime)
        ? clock.format(new Date(datetime))
        : datetime.slice(0, 10)
      if (item.purchased && delivered < item.purchased) throw new TrackingError('tracking_delivery')
      fact.delivered = delivered
      fact.deliveredAt = datetime
      fact.quote += ' · ' + datetime
    } else {
      const local = data.carrier_detail?.est_delivery_date_local
      const estimate = data.est_delivery_date
      const eta = calendar(local) ? local : timestamp(estimate) ? estimate.slice(0, 10) : undefined
      if (eta && state && state !== 'exception') {
        fact.eta = eta
        fact.quote += ' · ETA ' + eta
      }
    }
    return { fact, trackerId: data.id }
  } catch (error) {
    // Never surface API response bodies, signed URLs, recipient data or credentials.
    if (error instanceof TrackingError) throw error
    throw new TrackingError('tracking_unavailable')
  }
}
