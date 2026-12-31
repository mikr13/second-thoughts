import { test, expect } from '@playwright/test'
import { once } from 'node:events'
import { app } from '../src/http.ts'

test('An image-only PDF is read on device, invalid files stay local and alerts clear after a return', async ({
  page,
  context,
}) => {
  test.skip(!!process.env.REVIEW_URL, 'Local OCR and notification doubles only')
  const server = app({ database: ':memory:', now: () => new Date('2026-12-31T18:00:00Z') })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw Error('Missing server address.')
    const origin = 'http://127.0.0.1:' + addr.port
    const receipt = await context.newPage()
    await receipt.setViewportSize({ width: 1030, height: 440 })
    await receipt.setContent(
      '<main style="font:36px/1.6 Arial; padding:30px">Amazon<br>Order #111-2222222-3333333<br>Item: Canvas bag<br>Price: $45.00<br>Return by: 2027-01-02</main>',
    )
    const image = await receipt.screenshot({ type: 'jpeg', quality: 98 })
    await receipt.setContent(
      '<img width="720" src="data:image/jpeg;base64,' + image.toString('base64') + '"/>',
    )
    const pdf = await receipt.pdf({ format: 'Letter' })
    await receipt.close()
    const traffic: string[] = []
    context.on('request', (r) => {
      if (!r.url().startsWith(origin + '/') || r.method() !== 'GET')
        traffic.push(r.method() + ' ' + r.url().split('?')[0])
    })
    await page.addInitScript(() => {
      class UserAlert {
        static permission = 'default'
        static async requestPermission() {
          this.permission = 'granted'
          return this.permission
        }
        constructor(title: string, init: { body: string }) {
          sessionStorage.setItem('test-alert', title + ' ' + init.body)
        }
      }
      Object.defineProperty(window, 'Notification', { value: UserAlert })
    })
    await page.goto(origin + '/#purchases')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('Add receipt').click()
    const input = page.locator('input[type=file]')
    await input.setInputFiles({
      name: 'wrong.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('not a PDF'),
    })
    await expect(page.getByRole('alert')).toBeVisible()
    await input.setInputFiles({ name: 'scan.pdf', mimeType: 'application/pdf', buffer: pdf })
    const text = page.getByRole('dialog').getByRole('textbox')
    await expect(text).toHaveValue(/Canvas bag/i, { timeout: 18000 })
    await expect(text).toHaveValue(/111-2222222-3333333/)
    expect(traffic).toEqual([])
    await button('Import text').click()
    const row = page.locator('.order-row').filter({ hasText: 'Canvas bag' })
    await expect(row).toContainText('Jan 2')
    expect(traffic).toEqual(['POST ' + origin + '/api/purchases'])
    await page.getByRole('button', { name: /^Reminders/ }).click()
    await button('Enable desktop alerts').click()
    const alert = () => page.evaluate(() => sessionStorage.getItem('test-alert'))
    await expect.poll(alert).toContain('Second Thoughts')
    expect(await alert()).not.toContain('Canvas bag')
    await page.evaluate(() => sessionStorage.removeItem('test-alert'))
    await page.reload()
    await row.click()
    await button('Update purchase').click()
    await page.getByText('Return and refund', { exact: true }).click()
    await page.getByRole('combobox', { name: /Progress/ }).selectOption('received')
    await button('Save changes').click()
    await expect(page.getByRole('dialog')).toContainText('You confirmed')
    await button('Close').click()
    await page.getByRole('button', { name: /^Reminders/ }).click()
    await expect(page.getByRole('dialog').getByRole('link')).toHaveCount(0)
    expect(await alert()).toEqual(null)
  } finally {
    await server[Symbol.asyncDispose]()
  }
})
