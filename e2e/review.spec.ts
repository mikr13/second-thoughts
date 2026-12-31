import { test, expect, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { mkdirSync } from 'node:fs'

const remote = !!process.env.REVIEW_URL
const folder = '.data/' + (remote ? 'live' : 'local')
mkdirSync(folder, { recursive: true })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function check(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready)
  // Wait for the spring-driven amount and the moving receipt to settle before capturing.
  await page.waitForTimeout(950)
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    .toBe(true)
  await page.screenshot({ path: folder + '/' + name + '.png', fullPage: true, animations: 'disabled' })
  if (!remote) {
    const results = await new AxeBuilder({ page }).analyze()
    const issues = results.violations
      .filter((v) => ['critical', 'serious'].includes(v.impact ?? ''))
      .map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])])
    expect.soft(issues).toEqual([])
  }
}

for (const width of remote ? [1360] : [1360, 390, 320]) {
  test('Review purchases at ' + width, async ({ page, request, context }) => {
    await page.setViewportSize({ width, height: width > 500 ? 895 : 844 })
    if (width === 320) await page.emulateMedia({ reducedMotion: 'reduce' })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text())
    })
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const reset = await request.post('/api/scans', { data: { mode: 'demo', proof: false } })
    expect(reset.ok()).toBeTruthy()
    await page.goto('/')
    await expect(page.locator('#amount')).toContainText('129')
    await check(page, 'initial-' + width)
    await page.locator('.details').filter({ hasText: 'Headphones' }).click()
    await expect(page.getByRole('dialog')).toContainText(/holiday/i)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).not.toBeVisible({ timeout: 2000 })
    await button(page, 'Add delivery proof').click()
    await expect(page.locator('#amount')).toContainText('369')
    await expect(page.locator('.row').first()).toContainText('Camera')
    await check(page, 'proof-' + width)
    await page.locator('.details').filter({ hasText: 'Camera' }).click()
    await expect(page.getByRole('dialog')).toContainText('2026-12-17')
    await check(page, 'evidence-' + width)
    await page.getByRole('dialog').getByRole('button', { name: 'Create draft' }).click()
    await expect(button(page, 'Copy draft')).toBeVisible()
    await check(page, 'draft-' + width)
    await button(page, 'Copy draft').click()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('F-201')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).not.toBeVisible({ timeout: 2000 })
    await page.reload()
    await expect(page.locator('#amount')).toContainText('369')
    await button(page, 'Remove delivery proof').click()
    await expect(page.locator('#amount')).toContainText('129')
    await button(page, 'Box').click()
    await expect(page.locator('#amount')).toContainText('369', { timeout: 50000 })
    await page.locator('.details').filter({ hasText: 'Camera' }).click()
    await expect(page.getByRole('dialog')).toContainText('Your order F-201 was delivered on 2026-12-17.')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).not.toBeVisible({ timeout: 2000 })
    await button(page, 'Create draft').first().click()
    await expect(button(page, 'Copy draft')).toBeVisible({ timeout: 50000 })
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).not.toBeVisible({ timeout: 2000 })
    await button(page, 'Demo').click()
    await expect(page.locator('#amount')).toContainText('129')
    expect(errors).toEqual([])
  })
}

test('A failed Box refresh hides the old amount and prevents drafts until recovery', async ({ page }) => {
  test.skip(remote, 'Failure injection is local only')
  await page.goto('/')
  await button(page, 'Box').click()
  await expect(page.locator('#amount')).toContainText('369')
  await page.route('**/api/scans', (route) =>
    route.fulfill({ status: 503, json: { error: 'Box is temporarily unavailable.' } }),
  )
  await button(page, 'Refresh').click()
  await expect(page.getByRole('alert')).toContainText('unavailable')
  await expect(page.locator('#amount')).toHaveText('—')
  await expect(button(page, 'Create draft')).toHaveCount(0)
  await page.unroute('**/api/scans')
  await button(page, 'Refresh').click()
  await expect(page.locator('#amount')).toContainText('369')
  await expect(button(page, 'Create draft').first()).toBeEnabled()
})
