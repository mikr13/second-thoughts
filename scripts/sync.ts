import { mkdirSync } from 'node:fs'
import { createLedger, localSettings } from '../src/ledger.ts'

mkdirSync('.data', { recursive: true, mode: 0o700 })
const ledger = createLedger(localSettings())
try {
  const result = await ledger.sync()
  console.log(JSON.stringify(result))
  if (result.errors) process.exitCode = 1
} finally {
  ledger.close()
}
