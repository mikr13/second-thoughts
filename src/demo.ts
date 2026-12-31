import { readFileSync, readdirSync } from 'node:fs'
import { scan } from './returns.ts'
export function load(folder: string) {
  const dir = new URL('../fixtures/' + folder + '/', import.meta.url)
  return readdirSync(dir).map((id) => ({ id, text: readFileSync(new URL(id, dir), 'utf8') }))
}
if (import.meta.main) {
  const initial = load('initial')
  for (const docs of [initial, initial.concat(load('added'))]) {
    const summary = scan(docs, '2026-12-31')
    console.log('Simulated', summary.today, '· eligible purchase value $' + summary.actionableCents / 100)
    console.table(
      summary.cards.map(({ item, status, reason, deadline }) => ({ item, status, reason, deadline })),
    )
  }
}
