import { Problem } from './agent.ts'
import { merchants, type Fact, type Purchase } from './purchases.ts'

export function invalid(message = 'Check the purchase details and try again.'): never {
  throw new Problem(400, message)
}
function validateDate(value: unknown) {
  return (
    typeof value === 'string' &&
    /^(19|20|21)\d\d-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().startsWith(value)
  )
}
const dateFields = ['purchased', 'delivered', 'deadline', 'eta', 'shipBy', 'refundBy']
const extra = ['carrier', 'tracking', 'cents', 'refundCents', 'step', 'finalSale', 'days', 'anchor']
const steps = ['requested', 'sent', 'issued', 'received']
export function manual(raw: unknown, today: string, at: string, item?: Purchase): Fact {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid()
  const input = raw as Record<string, unknown>
  const allowed = [...dateFields, ...extra, ...(item ? [] : ['merchant', 'order', 'item'])]
  if (!Object.keys(input).length || Object.keys(input).some((key) => !allowed.includes(key))) invalid()
  for (const key of dateFields) {
    if (key in input && !validateDate(input[key])) invalid('Use a valid calendar date.')
  }
  for (const key of ['cents', 'refundCents']) {
    const value = input[key]
    if (
      key in input &&
      (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 99999999)
    )
      invalid('Check the dollar amount.')
  }
  const fields = input as Partial<Fact>
  const name = item?.item ?? fields.item
  const order = item?.order ?? fields.order
  const merchant = item?.merchant ?? fields.merchant
  if (
    !merchant ||
    !merchants.includes(merchant) ||
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 160 ||
    /[\u0000-\u001f\u007f]/.test(name) ||
    typeof order !== 'string' ||
    !/^#?[a-zA-Z0-9-]{3,64}$/.test(order)
  )
    invalid('Check the store, order number and item name.')
  if ('step' in fields && (!fields.step || !steps.includes(fields.step))) invalid()
  if ('finalSale' in fields && typeof fields.finalSale !== 'boolean') invalid()
  if ('days' in fields || 'anchor' in fields) {
    if (
      !Number.isInteger(fields.days) ||
      !fields.days ||
      fields.days < 1 ||
      fields.days > 365 ||
      !fields.anchor ||
      !['purchase', 'delivery'].includes(fields.anchor)
    )
      invalid('Choose the number of days and the start event.')
  }
  if ('tracking' in fields) {
    if (typeof fields.tracking !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9-]{5,49}$/.test(fields.tracking))
      invalid('Check the tracking number.')
    fields.tracking = fields.tracking.toUpperCase()
  }
  if (
    'carrier' in fields &&
    (typeof fields.carrier !== 'string' || !/^[a-zA-Z][a-zA-Z0-9 ._-]{0,39}$/.test(fields.carrier))
  )
    invalid('Check the carrier name.')
  const purchased = fields.purchased ?? item?.purchased
  const delivered = fields.delivered ?? item?.delivered
  if (
    (fields.purchased && fields.purchased > today) ||
    (fields.delivered && fields.delivered > today) ||
    (purchased && delivered && purchased > delivered)
  )
    invalid('Check the purchase and delivery dates.')
  const changes = Object.entries(input)
    .filter(([key]) => !['merchant', 'order', 'item'].includes(key))
    .map(
      ([key, value]) =>
        key + ' ' + (key.toLowerCase().endsWith('cents') ? '$' + (Number(value) / 100).toFixed(2) : value),
    )
  return {
    ...fields,
    merchant,
    order: order.replace(/^#/, '').toUpperCase(),
    item: name.trim(),
    source: 'manual',
    at,
    quote: changes.join(' · ') || 'Added by hand',
    ...(fields.delivered
      ? { shipping: 'delivered' }
      : fields.tracking || fields.eta
        ? { shipping: 'shipped' }
        : {}),
  }
}
