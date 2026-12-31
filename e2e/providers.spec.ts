import { test, expect } from '@playwright/test'
import { once } from 'node:events'
import { app } from '../src/http.ts'
import { providers } from '../test/providers.ts'

test('Gmail, tracker consent, recheck, carrier error and receipt evidence in the browser', async ({
  page,
}) => {
  test.skip(!!process.env.REVIEW_URL, 'Provider doubles run locally only.')
  const mock = providers()
  const server = app({ database: ':memory:' }, mock.options)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw Error('Missing server address.')
    const origin = 'http://127.0.0.1:' + addr.port
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const dialog = page.getByRole('dialog')
    const lamp = page.locator('.order-row').filter({ hasText: 'Brass desk lamp' })
    await page.goto(origin + '/#purchases')
    await button('Gmail').click()
    expect(mock.calls).toHaveLength(0)
    await button('Sync now').click()
    await expect(lamp).toContainText('Needs review')
    await lamp.click()
    await expect(dialog).toContainText('Gmail')
    await button('Check tracking').click()
    await expect(dialog).toContainText('fee')
    expect(mock.calls).toHaveLength(2)
    await button('Check with EasyPost').click()
    await expect(dialog).toContainText('Dec 23, 2026')
    await expect(dialog).toContainText('In transit')
    mock.fail(true)
    await button('Check tracking').click()
    await button('Check with EasyPost').click()
    await expect(dialog.getByRole('alert')).toContainText(/carrier/)
    mock.fail(false)
    await button('Check with EasyPost').click()
    await expect(dialog).toContainText('Jan 21, 2027')
    await expect(dialog).toContainText('12:01 PM')
    await expect(dialog).not.toContainText('Est. arrival')
    await page.reload()
    await expect(lamp).toContainText('Delivered')
    await expect(lamp).toContainText('Jan 21')
    expect(mock.calls.filter((name) => name.startsWith('POST'))).toEqual(['POST /v2/trackers'])
  } finally {
    await server[Symbol.asyncDispose]()
  }
})
