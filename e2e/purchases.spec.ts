import { test, expect, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { mkdirSync, readFileSync } from 'node:fs'

const remote = !!process.env.REVIEW_URL
test.beforeEach(async ({ page }) => page.setDefaultTimeout(remote ? 45000 : 9000))
const folder = '.data/' + (remote ? 'live' : 'local')
mkdirSync(folder, { recursive: true })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const row = (page: Page, item: string) => page.locator('.order-row').filter({ hasText: item })
const modal = (page: Page) => page.getByRole('dialog')
async function close(page: Page) {
  await button(page, 'Close').click()
  await expect(modal(page)).toBeHidden()
}
async function inspect(page: Page, name: string) {
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(450)
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth <= window.innerWidth + 1 &&
          [...document.querySelectorAll('dialog[open]')].every((d) => d.scrollWidth <= d.clientWidth + 1),
      ),
    )
    .toBe(true)
  await page.screenshot({
    path: folder + '/' + name + '.png',
    fullPage: !(await modal(page).isVisible()),
    animations: 'disabled',
  })
  if (!remote) {
    const { violations } = await new AxeBuilder({ page }).analyze()
    expect
      .soft(
        violations
          .filter((v) => ['critical', 'serious'].includes(v.impact ?? ''))
          .map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])]),
      )
      .toEqual([])
  }
}

for (const width of remote ? [1360] : [1360, 390, 320]) {
  test('Sample purchases at ' + width, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (req) => {
      if (
        req.url().includes('/api/purchases') &&
        (req.method() === 'GET' ? !req.url().includes('sample=1') : req.postDataJSON().sample !== true)
      )
        errors.push('Unexpected owner request')
    })
    await page.setViewportSize({ width, height: width > 500 ? 920 : 844 })
    if (width === 320) await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.goto('/#samples')
    if (!remote) {
      await button(page, 'Reset samples').click()
      await button(page, 'Restore samples').click()
      await expect(modal(page)).toBeHidden()
    }
    await expect(page.locator('.order-row')).toHaveCount(5)
    const hub = row(page, 'USB-C hub')
    await expect(hub).toContainText('Est. Jan 3')
    await expect(row(page, 'Film camera')).toContainText('Due today')
    await expect(row(page, 'Rangefinder')).toContainText('Needs review')
    await expect(row(page, 'Linen apron')).toContainText('Refund issued')
    await inspect(page, 'orders-' + width)
    await button(page, 'On the way').click()
    await expect(page.locator('.order-row')).toHaveCount(1)
    await hub.click()
    await expect(modal(page)).toContainText(/waiting for a confirmed delivery/i)
    await button(page, 'Simulate delivery').click()
    await button(page, 'Apply update').click()
    await expect(modal(page)).toContainText('Jan 30, 2027')
    await expect(modal(page)).toContainText('11:24 AM')
    await inspect(page, 'orders-delivered-' + width)
    await button(page, 'Copy request').click()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('USB-C hub')
    const downloaded = page.waitForEvent('download')
    await modal(page)
      .getByRole('link', { name: /Calendar reminder/ })
      .click()
    const file = await downloaded
    expect(readFileSync(await file.path(), 'utf8')).toContain('DTSTART:20270130T090000')
    await close(page)
    await expect(hub).toContainText('Delivered')
    await page.getByRole('button', { name: /^Reminders/ }).click()
    await expect(modal(page)).toContainText('USB-C hub')
    await close(page)
    await row(page, 'Linen apron').click()
    await button(page, 'Copy follow-up').click()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('refund status')
    await button(page, 'Update purchase').click()
    await page.getByRole('combobox', { name: 'Progress' }).selectOption('received')
    await button(page, 'Save changes').click()
    await expect(modal(page)).toContainText('You confirmed')
    await close(page)
    await page.reload()
    await expect(row(page, 'Linen apron')).toContainText('Refund received')
    await button(page, 'Reset samples').click()
    await button(page, 'Restore samples').click()
    await expect(hub).toContainText('Est. Jan 3')
    expect(errors).toEqual([])
  })
}

test('Manual item, delivery clock, partial credit and removal', async ({ page }) => {
  test.skip(remote, 'No owner requests on Sprite')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await button(page, 'Purchases').click()
  await expect(button(page, 'Add receipt')).toBeVisible()
  await inspect(page, 'purchases-empty')
  await button(page, 'Add receipt').click()
  await modal(page).getByRole('textbox').fill('Amazon\nOrder #111-2222222-4444444\nDelivered: 2026-12-01')
  await button(page, 'Import text').click()
  await page.getByText('1 unmatched update').click()
  await button(page, 'Dismiss').click()
  await expect(page.getByText('1 unmatched update')).toHaveCount(0)
  await button(page, 'Add receipt').click()
  await inspect(page, 'orders-import')
  await button(page, 'Add manually').click()
  await page.getByRole('combobox', { name: 'Store' }).selectOption('eBay')
  await page.getByLabel('Order number').fill('12-99999-54321')
  await page.getByLabel('Item', { exact: true }).fill('Ceramic mug')
  await page.getByLabel('Price ($)').fill('30.50')
  await page.getByText('Return terms', { exact: true }).click()
  await page.getByLabel('Window (days)').fill('30')
  await page.getByRole('combobox', { name: 'Starts after' }).selectOption('delivery')
  await inspect(page, 'orders-editor')
  await button(page, 'Save purchase').click()
  const mug = row(page, 'Ceramic mug')
  await expect(mug).toContainText('Needs review')
  await mug.click()
  await button(page, 'Update purchase').click()
  await page.getByLabel('Delivered', { exact: true }).fill('2022-12-31')
  await button(page, 'Save changes').click()
  await expect(modal(page)).toContainText('Jan 30, 2023')
  await button(page, 'Update purchase').click()
  await page.getByText('Return and refund', { exact: true }).click()
  await page.getByRole('combobox', { name: 'Progress' }).selectOption('received')
  await page.getByLabel('Refund ($)').fill('20')
  await button(page, 'Save changes').click()
  await expect(modal(page)).toContainText('Partial refund')
  await button(page, 'Remove purchase').click()
  await button(page, 'Confirm removal').click()
  await expect(mug).toHaveCount(0)
})

test('Imports reviewed PDF, screenshot OCR and pasted delivery text', async ({ page, context }) => {
  test.skip(remote, 'Exercise the actual readers locally without waking the Sprite')
  await page.goto('/#purchases')
  const receipt = await context.newPage()
  await receipt.setViewportSize({ width: 1024, height: 360 })
  await receipt.setContent(
    `<div style="font:32px/1.5 Arial; padding:28px">Amazon<br>Order #111-2222222-3333333<br>Item: Linen scarf<br>Price: $35.00<br>Returns within 14 days of delivery</div>`,
  )
  const pdf = await receipt.pdf({ format: 'A4' })
  const png = await receipt.screenshot()
  await receipt.close()
  const external: string[] = []
  page.on('request', (r) => {
    if (
      !r.url().startsWith('http://127.0.0.1:3193/') &&
      !r.url().startsWith('data:') &&
      !r.url().startsWith('blob:')
    )
      external.push(new URL(r.url()).hostname)
  })
  for (const file of [
    { name: 'receipt.pdf', mimeType: 'application/pdf', buffer: pdf },
    { name: 'image.png', mimeType: 'image/png', buffer: png },
  ]) {
    await button(page, 'Add receipt').click()
    await page.locator('input[type=file]').setInputFiles(file)
    const text = modal(page).getByRole('textbox')
    await expect(text).toHaveValue(/Linen scarf/i, { timeout: 25000 })
    await expect(text).toHaveValue(/111-2222222-3333333/)
    await button(page, 'Import text').click()
    await expect(modal(page)).toBeHidden()
    await expect(row(page, 'Linen scarf')).toHaveCount(1)
  }
  await button(page, 'Add receipt').click()
  const box = modal(page).getByRole('textbox')
  await box.fill('Unknown shop')
  await button(page, 'Import text').click()
  await expect(modal(page).getByRole('alert')).toContainText('No clear match')
  await box.fill('Amazon\nOrder #111-2222222-3333333\nDelivered: 2022-12-01')
  await button(page, 'Import text').click()
  await expect(row(page, 'Linen scarf')).toContainText('Delivered')
  await row(page, 'Linen scarf').click()
  await expect(modal(page)).toContainText('PDF')
  await expect(modal(page)).toContainText('Screenshot')
  await expect(modal(page)).toContainText('Dec 15, 2022')
  await button(page, 'Remove purchase').click()
  await button(page, 'Confirm removal').click()
  await expect(row(page, 'Linen scarf')).toHaveCount(0)
  expect(external).toEqual([])
})

test('Desktop alerts are opt-in and avoid repeat notifications in one tab', async ({ page }) => {
  test.skip(remote, 'Use a synthetic Notification implementation only on localhost')
  await page.addInitScript(() => {
    Object.defineProperty(window, 'Notification', {
      value: class {
        static permission = 'granted'
        static async requestPermission() {
          return 'granted'
        }
        constructor(title: string, options: { body: string }) {
          sessionStorage.setItem('notices', String(Number(sessionStorage.getItem('notices') || 0) + 1))
          sessionStorage.setItem('content', title + ' ' + options.body)
        }
      },
    })
  })
  await page.goto('/#purchases')
  await button(page, 'Add receipt').click()
  const { today: iso } = await (await page.request.get('/api/purchases')).json()
  await modal(page)
    .getByRole('textbox')
    .fill('Amazon\nOrder #111-3333333-5555555\nItem: Private sweater\nReturn by: ' + iso)
  await button(page, 'Import text').click()
  await expect(row(page, 'Private sweater')).toContainText('Due today')
  const count = () => page.evaluate(() => sessionStorage.getItem('notices'))
  expect(await count()).toBeNull()
  await page.getByRole('button', { name: /^Reminders/ }).click()
  await button(page, 'Enable desktop alerts').click()
  await expect.poll(count).toBe('1')
  expect(await page.evaluate(() => sessionStorage.getItem('content'))).not.toContain('sweater')
  await page.reload()
  await expect(row(page, 'Private sweater')).toContainText('Due today')
  await page.getByRole('button', { name: /^Reminders/ }).click()
  await button(page, 'Turn off desktop alerts').click()
  await expect(button(page, 'Enable desktop alerts')).toBeVisible()
  expect(await count()).toBe('1')
  await close(page)
  await row(page, 'Private sweater').click()
  await button(page, 'Remove purchase').click()
  await button(page, 'Confirm removal').click()
  await expect(row(page, 'Private sweater')).toHaveCount(0)
})
