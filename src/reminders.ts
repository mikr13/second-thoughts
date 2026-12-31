import type { Purchase } from './purchases.ts'

const title = { return: 'Request return', ship: 'Send return', refund: 'Check refund' }
function escape(value: string) {
  return value
    .replaceAll('\\', '\\\\')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/[,;]/g, '\\$&')
}
// RFC 5545 uses CRLF and folds at 75 octets, without splitting a code point.
function fold(line: string) {
  let out = ''
  let length = 0
  for (const ch of line) {
    const bytes = Buffer.byteLength(ch)
    if (length + bytes > 75) {
      out += '\r\n '
      length = 1
    }
    out += ch
    length += bytes
  }
  return out
}

export function reminderFile(item: Purchase, now: Date, sample: boolean) {
  if (!item.reminder) throw Error('No reminder available.')
  const { date, kind } = item.reminder
  const summary =
    (sample ? '[Sample] ' : '') + title[kind] + ' · ' + item.merchant + ' · ' + escape(item.item)
  // Floating local time keeps the alert at 9am in the calendar owner's timezone.
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Second Thoughts//Purchases//EN',
    'BEGIN:VEVENT',
    'UID:' + (sample ? 'demo-' : '') + item.id + '-' + kind + '@second-thoughts.local',
    'DTSTAMP:' +
      now
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d{3}/, ''),
    'DTSTART:' + date.replaceAll('-', '') + 'T090000',
    'DURATION:PT15M',
    'CLASS:PRIVATE',
    'SUMMARY:' + summary,
    ...(kind === 'refund' ? ['PT0M'] : ['-P3D', '-P1D', 'PT0M']).flatMap((offset) => [
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'DESCRIPTION:' + summary,
      'TRIGGER:' + offset,
      'END:VALARM',
    ]),
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]
    .map(fold)
    .join('\r\n')
}
