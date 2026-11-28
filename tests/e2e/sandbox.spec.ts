import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'

test('a customer can register, launch, connect, delete and sign back in', async ({ page }) => {
  const email = `e2e-${randomUUID()}@example.test`
  const password = 'e2e-test-password-123'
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

  await page.getByLabel('Sandbox name').fill('Browser workspace')
  await page.getByRole('button', { name: 'Launch' }).click()
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeEnabled()
  await page.reload()
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await page.getByLabel('Shell command').fill('pwd')
  await page.getByRole('button', { name: 'Run', exact: true }).click()
  const console = page.getByRole('region', { name: 'Command console' })
  await expect(console).toContainText('/sandbox')
  await expect(console).toContainText('[exit 0]')

  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Delete Browser workspace' }).click()
  await expect(page.getByText('No sandboxes yet')).toBeVisible()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Sign in to Kunemi Cloud' })).toBeVisible()
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByText('No sandboxes yet')).toBeVisible()
})
