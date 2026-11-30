import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'

test('a customer can register, launch, connect, delete and sign back in', async ({ page }) => {
  const email = `e2e-${randomUUID()}@example.test`
  const password = 'e2e-test-password-123'
  const terminalRequests: string[] = []
  const launcherRequests: string[] = []
  const browserErrors: string[] = []
  page.on('pageerror', (error) => browserErrors.push(error.message))
  page.on('request', (request) => {
    if (/\/assets\/browser-terminal-.*\.js$/.test(request.url()))
      terminalRequests.push(request.url())
    if (/\/assets\/sandbox-launcher-.*\.js$/.test(request.url()))
      launcherRequests.push(request.url())
  })
  await page.goto('/')
  await expect(page).toHaveTitle('Kunemi Cloud')
  await page.getByRole('button', { name: 'New here? Create an account' }).click()
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByRole('heading', { name: 'Sandboxes', exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Billing', exact: true }).click()
  await expect(page.getByText('Demo access is active.', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Sandboxes', exact: true }).click()

  await page.getByRole('button', { name: 'Browse agent kits' }).click()
  await page.getByLabel('Search agent kits').fill('antigravity')
  expect(launcherRequests).toEqual([])
  await page.getByRole('button', { name: 'Configure' }).click()
  const launcher = page.getByRole('form', { name: 'New sandbox' })
  const antigravity = launcher.getByRole('radio', { name: 'Antigravity' })
  await expect(antigravity).toBeChecked()
  expect((await antigravity.boundingBox())?.width).toBeGreaterThan(70)
  expect(launcherRequests.length).toBeGreaterThan(0)
  await launcher.getByLabel('Sandbox name').fill('Browser workspace')
  await launcher.getByRole('radio', { name: 'Custom' }).click()
  await launcher.getByLabel('Hours (1–24)').fill('2')
  await expect(launcher.getByRole('region', { name: 'Run summary' })).toContainText('2 hours')
  await expect(launcher.getByRole('button', { name: 'Launch', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'your Gemini API key' }).click()
  await page.getByLabel('GEMINI_API_KEY').fill('test-gemini-key-123456')
  await page.getByRole('button', { name: 'Save key' }).click()
  await expect(launcher.getByRole('button', { name: 'Launch', exact: true })).toBeEnabled()
  await launcher.getByRole('button', { name: 'Launch', exact: true }).click()
  await expect(page.getByText('Antigravity · Stops at', { exact: false })).toBeVisible()
  await page.reload()
  const connect = page.getByRole('button', { name: 'Connect', exact: true })
  await expect(connect).toBeEnabled()
  expect(terminalRequests).toEqual([])
  await connect.click()

  const terminal = page.getByRole('region', { name: 'Interactive terminal' })
  await expect(terminal.getByRole('status')).toHaveText('Connected')
  expect(terminalRequests.length).toBeGreaterThan(0)
  await terminal.locator('.xterm-helper-textarea').pressSequentially('pwd')
  await terminal.locator('.xterm-helper-textarea').press('Enter')
  await expect(terminal.locator('.xterm-accessibility-tree')).toContainText('/sandbox')
  await terminal.getByRole('button', { name: 'Detach' }).click()
  await expect(terminal).toHaveCount(0)
  await page.getByRole('tab', { name: 'Run command' }).click()
  await page.getByLabel('Shell command').fill('pwd')
  await page.getByRole('button', { name: 'Run', exact: true }).click()
  const console = page.getByRole('region', { name: 'Command console' })
  await expect(console).toContainText('/sandbox')
  await expect(console).toContainText('[exit 0]')

  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(page.getByText('Sleeping', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(page.getByRole('tab', { name: 'Terminal', exact: true })).toBeEnabled()

  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Delete Browser workspace' }).click()
  await expect(page.getByText('No sandboxes yet')).toBeVisible()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Sign in to Kunemi Cloud' })).toBeVisible()
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByText('No sandboxes yet')).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    const config = await response.json()
    await route.fulfill({
      response,
      json: {
        ...config,
        sandbox_limits: {
          ...config.sandbox_limits,
          vcpus: 3,
          memory_mib: 768,
          default_ttl_hours: 4,
        },
      },
    })
  })
  await page.reload()
  await page.getByRole('button', { name: 'New', exact: true }).click()
  const mobileLauncher = page.getByRole('form', { name: 'New sandbox' })
  await expect(mobileLauncher).toBeVisible()
  await expect(mobileLauncher.getByRole('radio', { name: '4 hours', exact: true })).toBeChecked()
  await expect(mobileLauncher.getByText('3 vCPU · 768 MiB RAM')).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390)
  expect(browserErrors).toEqual([])
})
