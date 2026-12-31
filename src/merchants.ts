import { merchants, type Fact, type Merchant, type Source } from './purchases.ts'

type Input = {
  text: string
  html?: string
  from?: string
  subject?: string
  source?: Source
  at?: string
}

export const domains: Record<string, Merchant> = {
  'amazon.com': 'Amazon',
  'walmart.com': 'Walmart',
  'ebay.com': 'eBay',
  'temu.com': 'Temu',
  'temuemail.com': 'Temu',
  'temumail.com': 'Temu',
  'temuofficial.com': 'Temu',
  'temufavor.com': 'Temu',
}

// Match only one address, not a display name, partial domain or arbitrary reply-to.
export function senderDomain(from: string) {
  const email = from.trim().match(/^[^<>@,\r\n]*<([^<>]+)>$/)?.[1] ?? from.trim()
  const domain = email.match(/^[\w.+-]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i)?.[1].toLowerCase()
  if (domain && Object.hasOwn(domains, domain.split('.').slice(-2).join('.'))) return domain
}

function store(input: Input, lines: string[]): Merchant | undefined {
  if (input.from !== undefined) {
    const host = senderDomain(input.from)
    return host ? domains[host.split('.').slice(-2).join('.')] : undefined
  }
  if (input.source === 'gmail') return
  const candidates = merchants.filter((name) => {
    const words = new RegExp(
      '^(?:(?:merchant|store|from|sold by)[: ]+|your |thanks for shopping (?:at |with )?)?' +
        name +
        '(?:\\.com)?(?:\\s|$|[·:!-])',
      'i',
    )
    return lines.some((line) => words.test(line))
  })
  if (candidates.length === 1) return candidates[0]
}

const formats: Record<Merchant, RegExp> = {
  Amazon: /^\d{3}-\d{7}-\d{7}$/,
  Walmart: /^\d{6,20}(?:-\d{3,16})?$/,
  eBay: /^(?:\d{2}-\d{5}-\d{5}|\d{12})$/,
  Temu: /^PO-?\d{3,20}(?:-\d{3,20}){0,2}$/i,
}

function orderId(merchant: Merchant, raw: unknown) {
  if (typeof raw !== 'string' || !formats[merchant].test(raw)) return
  if (merchant === 'eBay' && raw.length === 12) return raw.replace(/^(..)(.....)(.....)$/, '$1-$2-$3')
  return raw.toUpperCase()
}

function textOrders(merchant: Merchant, lines: string[]) {
  const ids = new Set<string>()
  for (const line of lines) {
    // Temu includes the PO code in the confirmation subject. Amazon often uses
    // just the hyphenated number on its own line below the order heading.
    const matches =
      merchant === 'Temu'
        ? line.matchAll(/\b(PO-?\d[\d-]{4,46})\b/gi)
        : merchant === 'Amazon'
          ? line.matchAll(/\b(\d{3}-\d{7}-\d{7})\b/g)
          : line.matchAll(/\border\s*(?:(?:id|number|no\.?)\s*)?[:# ]+([\d-]{5,48})\b/gi)
    for (const match of matches) {
      const id = orderId(merchant, match[1])
      if (id) ids.add(id)
    }
  }
  return ids
}

const months = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
]

function date(value: string | undefined) {
  if (!value) return
  const raw = value
    .trim()
    .replace(
      /^(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?),? +/i,
      '',
    )
  const iso = raw.match(
    /^(\d{4}-\d\d-\d\d)(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))?\.?$/,
  )
  const numeric = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\.?$/)
  const named = raw.match(/^([a-z]{3,9})\.? +(\d{1,2})(?:st|nd|rd|th)?,? +(\d{4})\.?$/i)
  const month = named?.[1].toLowerCase()
  const n = named ? months.findIndex((m) => m === month || m.slice(0, 3) === month) + 1 : Number(numeric?.[1])
  const day = named ?? numeric
  const result =
    iso?.[1] ?? (day && day[3] + '-' + String(n).padStart(2, '0') + '-' + day[2].padStart(2, '0'))
  if (iso && raw[10] === 'T' && !Number.isFinite(Date.parse(raw))) return
  if (
    result &&
    /^(19|20|21)/.test(result) &&
    Number.isFinite(Date.parse(result)) &&
    new Date(result).toISOString().startsWith(result)
  )
    return result
}

function cents(raw: string) {
  const m = raw.match(/^(?:USD *\$?|(?:US *)?\$) *(\d{1,7}|\d{1,3}(?:,\d{3}){1,2})(?:\.(\d\d))?(?: USD)?$/i)
  if (!m) return
  const amount = Number(m[1].replaceAll(',', '')) * 100 + Number(m[2] ?? 0)
  if (amount > 0 && amount < 100000000) return amount
}

function itemName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 120 &&
    /[\p{L}\p{N}]/u.test(value) &&
    !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value) &&
    !/[\r\n<>@]|https?:|(?:^|\s)(?:sub ?total|total|tax|shipping|discount|balance|savings|refund|grand total|fees|delivery|payment|order #)\b/i.test(
      value,
    )
  )
}

function linesOf(raw: string) {
  const lines = raw
    .split(/\r?\n/)
    .map((s) =>
      s
        .replace(/\s+/g, ' ')
        .replace(/^[•·] */, '')
        .trim(),
    )
    .filter(Boolean)
  const result: string[] = []
  // In exported PDFs and HTML tables the value is often in the next cell.
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (
      lines[i + 1] &&
      /^(?:order(?: number| no\.?| id| placed| date| total)?|(?:estimated |expected )?delivery(?: date)?|arriving|delivered(?: on)?|return by|returns? eligible until|return window closes(?: on)?|tracking(?: number| id)?|carrier|price|item|product|purchased|refund amount|refund by|ship by)\s*[:#]?$/i.test(
        line,
      )
    )
      result.push(line + (/^(?:item|product)$/i.test(line) ? ': ' : ' ') + lines[++i])
    else result.push(line)
  }
  return result
}

type Offer = {
  name?: string
  itemOffered?: { name?: string }
  priceCurrency?: string
  price?: string | number
  eligibleQuantity?: { value?: number | string }
}
type Order = {
  orderNumber?: string
  orderDate?: string
  merchant?: { name?: string }
  priceCurrency?: string
  acceptedOffer?: Offer | Offer[]
}
type Schema = Order & {
  '@type': 'Order' | 'ParcelDelivery'
  deliveryAddress?: { addressCountry?: string }
  trackingNumber?: string
  carrier?: { name?: string }
  expectedArrivalUntil?: string
  partOfOrder?: Order
  itemShipped?: Offer | Offer[]
}

// Extract visible text and only schema.org JSON data. No DOM, URL loading,
// script evaluation or interpretation of any instructions in a message.
function unpack(html: string) {
  const schemas: Schema[] = []
  const parts: string[] = []
  const tags = /<!--|<\/?[a-z][^<>]{0,4096}>/gi
  const lower = html.replace(/[A-Z]/g, (letter) => letter.toLowerCase())
  let start = 0
  let tag
  while ((tag = tags.exec(html))) {
    parts.push(html.slice(start, tag.index))
    start = tags.lastIndex
    const name = tag[0].match(/^<\/?([a-z0-9]+)/i)?.[1].toLowerCase()
    if (tag[0] === '<!--' || ((name === 'script' || name === 'style') && !tag[0].startsWith('</'))) {
      const close = name ? '</' + name + '>' : '-->'
      const end = lower.indexOf(close, start)
      if (end < 0) {
        start = html.length
        break
      }
      if (name === 'script' && /\btype\s*=\s*["']application\/ld\+json["']/i.test(tag[0])) {
        try {
          const data = JSON.parse(html.slice(start, end))
          for (const entry of [data['@graph'] ?? data].flat()) {
            if (entry?.['@type'] === 'Order' || entry?.['@type'] === 'ParcelDelivery') schemas.push(entry)
          }
        } catch {}
      }
      start = tags.lastIndex = end + close.length
    } else if (name && /^(br|p|div|tr|td|li|h[1-6]|hr|th|table)$/.test(name)) parts.push('\n')
  }
  const entities: Record<string, string> = {
    nbsp: ' ',
    amp: '&',
    dollar: '$',
    apos: "'",
    quot: '"',
    ndash: '–',
    mdash: '—',
  }
  const text = (parts.join('') + html.slice(start)).replace(
    /&(#x[\da-f]{1,6}|#\d{1,7}|\w{1,8});/gi,
    (s, code: string) => {
      if (!code.startsWith('#')) return entities[code] ?? s
      const n = Number(code.slice(1).replace(/^x/i, '0x'))
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' '
    },
  )
  return { text, schemas }
}

const dateFields = {
  purchased:
    /^(?:order placed(?: on)?|ordered(?: on)?|order date|date of purchase|purchase date|purchased(?: on)?)[: ]+(.+)$/i,
  eta: /^(?:estimated delivery(?: date)?|expected delivery(?: date)?|arriving|arrives|expected arrival|estimated arrival|delivery estimate|delivery by|eta)(?: on| by)?[: ]+(.+)$/i,
  delivered:
    /^(?:(?:your )?(?:package|shipment|order|item) (?:was |has been )?)?delivered(?: on)?[: ]+(.+)$/i,
  deadline:
    /^(?:return by|return deadline|returns? (?:eligible |accepted )?(?:through|until|by)|return window closes(?: on)?|eligible for return (?:through|until)|returnable (?:until|through)|last (?:day|date) to return|start a return by|return eligible until)[: ]+(.+)$/i,
  shipBy:
    /^(?:ship(?: it)?(?: back)? by|send(?: it)? back by|mail by|drop off by|ship your return by)[: ]+(.+)$/i,
  refundBy: /^(?:refund(?: expected| due)? by|expect (?:your )?refund by|expected refund date)[: ]+(.+)$/i,
} as const

const steps = {
  requested:
    /^(?:(?:your )?return (?:has been |was )?(?:requested|approved|started|initiated)|return request (?:received|approved))\b/i,
  sent: /^(?:(?:your )?return (?:has been |was )?(?:shipped|sent|received|dropped off|in transit)|we(?:'ve)? received your return)\b/i,
  issued:
    /^(?:(?:your )?refund (?:has been |was )?(?:issued|processed|sent)|we(?:'ve)? (?:issued|processed) (?:a |your )?refund|refunded)\b/i,
} as const
const shippingStates = {
  exception:
    /^(?:delayed|delivery exception|(?:your )?(?:package|order|delivery) (?:is |has been )?delayed)\b/i,
  out_for_delivery: /^(?:(?:your )?(?:order|package|item) (?:is )?)?out for delivery\b/i,
  in_transit: /^(?:(?:your )?(?:order|package|item) (?:is )?)?(?:in transit|on (?:its|the) way)\b/i,
  shipped: /^(?:(?:your )?(?:order|package|item) (?:has |was )?)?shipped\b/i,
} as const
const carrier = /^[a-z][a-z\d ._-]{0,47}$/i
const tracking = /^(?=[a-z0-9-]*\d)[a-z0-9][a-z0-9-]{4,63}$/i

type Fields = Partial<Fact>
function put<K extends keyof Fact>(fields: Fields, name: K, value: Fact[K] | undefined) {
  if (value === undefined) return
  if (fields[name] !== undefined && fields[name] !== value) throw Error('Conflicting receipt fields')
  fields[name] = value
}

function readLine(fields: Fields, line: string): string | undefined {
  for (const [key, pattern] of Object.entries(dateFields)) {
    const match = line.match(pattern)
    if (!match) continue
    const raw = match[1].replace(/ at \d{1,2}:\d\d ?(?:am|pm)\.?$/i, '')
    const value = date(raw)
    if (!value) continue
    put(fields, key as keyof typeof dateFields, value)
    if (key === 'delivered') {
      if (raw[10] === 'T' && Number.isFinite(Date.parse(raw))) put(fields, 'deliveredAt', raw)
      fields.shipping = 'delivered'
    }
    return line
  }
  const window = line.match(
    /^(?:returns?(?: accepted)?|returnable|return window:?|eligible for return|return this item)(?: within| for)? (\d{1,3}) (?:calendar )?days (?:after|from|of) (?:the )?(?:date of )?(purchase|delivery)(?: date)?\.?$/i,
  )
  if (window && Number(window[1]) > 0 && Number(window[1]) <= 365) {
    put(fields, 'days', Number(window[1]))
    put(fields, 'anchor', window[2].toLowerCase() as Fact['anchor'])
    return line
  }
  if (
    /^(?:final sale|non[- ]returnable|returns? not accepted|no returns|this item is not returnable)\.?$/i.test(
      line,
    )
  ) {
    fields.finalSale = true
    return line
  }
  const code = line.match(
    /^(?:(UPS|USPS|DHL|FedEx|Amazon Logistics) )?tracking(?: number| no\.?| id| code)?[:# ]+([a-z0-9-]{5,64})$/i,
  )
  if (code && tracking.test(code[2])) {
    put(fields, 'tracking', code[2].toUpperCase())
    put(fields, 'carrier', code[1])
    return line
  }
  const name = line.match(
    /^(?:shipping carrier|carrier|shipped (?:via|with|by)|delivered by)[: ]+(.+)$/i,
  )?.[1]
  if (
    name &&
    carrier.test(name) &&
    (!/^delivered by /i.test(line) || /^(?:ups|usps|fedex|dhl|amazon(?: logistics)?)$/i.test(name))
  ) {
    put(fields, 'carrier', name)
    return line
  }
  for (const [step, pattern] of Object.entries(steps)) {
    const match = line.match(pattern)
    if (!match) continue
    put(fields, 'step', step as Fact['step'])
    if (step === 'issued') {
      const amount = cents(line.slice(match[0].length).replace(/^[: ]*(?:(?:of|for) )?/i, ''))
      put(fields, 'refundCents', amount)
      if (amount) return line
    }
    return match[0]
  }
  const refund = line.match(/^(?:refund amount|amount refunded|refund total)[: ]+(.+)$/i)?.[1]
  if (refund && cents(refund)) {
    put(fields, 'refundCents', cents(refund))
    return line
  }
  for (const [status, pattern] of Object.entries(shippingStates)) {
    const match = line.match(pattern)
    if (!match || fields.shipping === 'delivered') continue
    put(fields, 'shipping', status as Fact['shipping'])
    return match[0]
  }
}

type Section = { fields: Fields; quotes: string[] }
function section(): Section {
  return { fields: {}, quotes: [] }
}

function sectionsOf(lines: string[]) {
  const header = section()
  const items: Section[] = []
  let current = header
  for (const line of lines) {
    if (line.length > 256 || line.includes('@') || /https?:\/\//i.test(line)) continue
    const matched = readLine(current.fields, line)
    if (matched) {
      current.quotes.push(matched)
      continue
    }
    const price = line.match(
      /^(?:(?:item price|price|amount paid|unit price)[: ]+)?((?:USD|US *\$|\$).*)$/i,
    )?.[1]
    if (price && current !== header && cents(price)) {
      put(current.fields, 'cents', cents(price))
      current.quotes.push(line)
      continue
    }
    const labelled =
      line.match(/^(?:item(?: name)?|product(?: name)?)\s*:\s*(.+)$/i)?.[1] ??
      line.match(/^ordered:\s*[“"](.+?)[”"]$/i)?.[1]
    const inline = (labelled ?? line).match(/^(.+?)\s+(?:[-|·] )?((?:USD|US *\$|\$) *[\d,.]+(?: USD)?)$/i)
    if (
      !labelled &&
      inline &&
      /[:?!]|^(?:save|coupon|promotion|payment|paid|credit|your|balance|price|sale|gift card|tax|amount|shipping|discount|delivery|order|you|tip|subtotal)\b/i.test(
        inline[1],
      )
    )
      continue
    const item = inline?.[1] ?? labelled
    if (!itemName(item)) continue
    current = section()
    current.fields.item = item
    if (inline) put(current.fields, 'cents', cents(inline[2]))
    current.quotes.push(line)
    items.push(current)
    if (items.length > 25) throw Error('Too many items')
  }
  return { header, items }
}

function schemaFields(data: Schema[], merchant: Merchant, ids: Set<string>) {
  const sections: Section[] = []
  for (const entry of data) {
    const parcel = entry['@type'] === 'ParcelDelivery'
    const order = parcel ? entry.partOfOrder : entry
    const id = orderId(merchant, order?.orderNumber)
    if (!order || !id) continue
    ids.add(id)
    const name = order.merchant?.name
    if (typeof name === 'string' && name.toLowerCase().replace(/\.com$/, '') !== merchant.toLowerCase())
      throw Error('Merchant mismatch')
    if (order.priceCurrency && order.priceCurrency !== 'USD') throw Error('Unsupported currency')
    if (entry.deliveryAddress?.addressCountry && entry.deliveryAddress.addressCountry !== 'US')
      throw Error('Unsupported market')
    const offers = [parcel ? entry.itemShipped : order.acceptedOffer].flat()
    if (offers.length > 25) throw Error('Too many offers')
    for (const offer of offers) {
      const item = parcel ? offer?.name : offer?.itemOffered?.name
      const current = section()
      const { fields, quotes } = current
      if (itemName(item)) {
        fields.item = item
        quotes.push(item)
      } else if (!parcel) continue
      if (parcel) {
        if (typeof entry.trackingNumber === 'string' && tracking.test(entry.trackingNumber)) {
          fields.tracking = entry.trackingNumber.toUpperCase()
          quotes.push(entry.trackingNumber)
        }
        if (typeof entry.carrier?.name === 'string' && carrier.test(entry.carrier.name))
          fields.carrier = entry.carrier.name
        if (typeof entry.expectedArrivalUntil === 'string' && date(entry.expectedArrivalUntil)) {
          fields.eta = date(entry.expectedArrivalUntil)
          quotes.push(entry.expectedArrivalUntil)
        }
        if (!fields.tracking && !fields.eta) continue
      } else {
        if (typeof order.orderDate === 'string' && date(order.orderDate)) {
          fields.purchased = date(order.orderDate)
          quotes.push(order.orderDate)
        }
        if (offer?.priceCurrency && offer.priceCurrency !== 'USD') throw Error('Unsupported currency')
        if (
          offer &&
          (offer.priceCurrency ?? order.priceCurrency) === 'USD' &&
          Number(offer.eligibleQuantity?.value ?? 1) === 1
        ) {
          const amount = cents('USD ' + offer.price)
          if (amount) {
            fields.cents = amount
            quotes.push('USD ' + offer.price)
          }
        }
      }
      sections.push(current)
      if (sections.length > 25) throw Error('Too many offers')
    }
  }
  return sections
}

function fieldsOf(input: Input, text: string, data: Schema[]): Fact[] {
  const lines = linesOf((input.subject ?? '') + '\n' + text)
  const merchant = store(input, lines)
  if (!merchant || lines.some((s) => /\b(?:CAD|AUD|NZD|EUR|GBP|MXN)\b|(?:CA|AU|NZ|MX)\$|[£€]/i.test(s)))
    return []
  const ids = textOrders(merchant, lines)
  const structured = schemaFields(data, merchant, ids)
  if (ids.size !== 1) return []
  const [order] = ids
  const { header, items } = sectionsOf(lines)
  // Accept structured and visible fields only when item identity agrees.
  for (const entry of structured) {
    const found = items.find((item) => item.fields.item === entry.fields.item)
    if (!found) {
      items.push(entry)
      continue
    }
    for (const [key, value] of Object.entries(entry.fields)) put(found.fields, key as keyof Fact, value)
    found.quotes.push(...entry.quotes)
  }
  if (items.length > 25) return []
  // Preserve a separate package-level update. The lifecycle matcher will
  // attach it only where a tracking number resolves the ambiguity.
  if (items.length !== 1) items.push(header)
  const result: Fact[] = []
  for (const item of items) {
    if (item !== header) {
      // Do not copy a package notice or refund to every item in the order.
      if (items.length === 1) {
        for (const [key, value] of Object.entries(header.fields)) put(item.fields, key as keyof Fact, value)
        item.quotes.push(...header.quotes)
      } else if (header.fields.purchased) {
        put(item.fields, 'purchased', header.fields.purchased)
        const excerpt = header.quotes.find((q) => dateFields.purchased.test(q))
        if (excerpt) item.quotes.push(excerpt)
      }
    }
    const f = item.fields
    if (
      !f.item &&
      !f.tracking &&
      !f.shipping &&
      !f.eta &&
      !f.step &&
      !f.deadline &&
      !f.days &&
      !f.finalSale &&
      !f.refundBy &&
      !f.shipBy
    )
      continue
    const quote = [...new Set(item.quotes)].join(' · ').slice(0, 280)
    if (!quote) continue
    result.push({
      merchant,
      order,
      source: input.source ?? 'text',
      quote,
      ...(input.at ? { at: input.at } : {}),
      ...f,
    })
  }
  return result
}

// Unknown templates, multiple orders, or conflicting fields are skipped. A
// missed import is preferable to making a return decision on the wrong item.
export function parseMerchant(input: Input): Fact[] {
  try {
    if (
      input.text.length > 262144 ||
      (input.html?.length ?? 0) > 262144 ||
      (input.subject?.length ?? 0) > 1024
    )
      return []
    const { text, schemas } = unpack(input.html ?? '')
    if (!input.text.trim()) return fieldsOf(input, text, schemas)
    const plain = fieldsOf(input, input.text, schemas)
    if (plain.some((f) => f.item) || !text) return plain
    const alternative = fieldsOf(input, text, schemas)
    return alternative.length ? alternative : plain
  } catch {
    return []
  }
}
