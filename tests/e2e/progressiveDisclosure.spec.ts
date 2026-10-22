import path from 'node:path'

import { expect, test } from '@playwright/test'

import { acceptFixtureUnitsAsMeters } from './helpers/importUnits'

test.beforeEach(async ({ page }) => {
  await acceptFixtureUnitsAsMeters(page)
})

test('keeps editing space clear while details, queue history and errors remain accessible', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('./')
  await page.getByLabel('选择模型及依赖文件').setInputFiles(path.resolve('tests/fixtures/generated/point-cloud/colored.xyz'))
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型')
  await page.locator('.scene-tree-node:not(.scene-tree-node--root)').first().click()
  await page.locator('[data-mode="json"]').click()
  const editor = page.getByTestId('json-editor')
  const initial = await editor.inputValue()
  await expect(page.locator('.model-load-queue__summary')).toHaveCount(0)
  await expect(page.locator('.action-status')).toHaveCount(0)
  const bounds = await editor.boundingBox()
  expect(bounds!.y).toBeLessThan(280)
  expect(bounds!.height).toBeGreaterThan(480)

  const details = page.getByRole('button', { name: '对象详情' })
  await details.focus()
  await page.keyboard.press('Enter')
  await expect(details).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('.object-details')).toContainText('逐点数据')
  await page.keyboard.press('Escape')
  await expect(details).toHaveAttribute('aria-expanded', 'false')
  await expect(details).toBeFocused()

  const help = page.locator('.model-viewport__help summary')
  await help.focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.model-viewport__help-content')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.model-viewport__help-content')).not.toBeVisible()
  await expect(help).toBeFocused()

  const statistics = page.locator('.model-status-bar__statistics summary')
  await statistics.focus()
  await page.keyboard.press('Enter')
  const statisticsPanel = page.getByRole('region', { name: '场景统计' })
  await expect(statisticsPanel).toBeInViewport({ ratio: 1 })
  await expect(statisticsPanel.locator('dt')).toHaveCount(9)
  await page.keyboard.press('Escape')
  await expect(statisticsPanel).not.toBeVisible()
  await expect(statistics).toBeFocused()

  const queue = page.locator('.editor-toolbar button[name="toggle-queue"]')
  await queue.click()
  await expect(page.locator('[data-queue-item].is-succeeded')).toHaveCount(1)
  await queue.click()
  await expect(page.locator('.model-load-queue__summary')).toHaveCount(0)

  await page.setViewportSize({ width: 800, height: 600 })
  await page.locator('button[name="show-inspector"]').click()
  await editor.fill('{')
  await expect(editor).toHaveAttribute('aria-invalid', 'true')
  await expect(page.getByTestId('apply')).toBeDisabled()
  await expect(page.locator('.action-status')).toBeInViewport({ ratio: 1 })
  await expect(page.getByTestId('cancel')).toBeInViewport({ ratio: 1 })
  await page.locator('.issue-list').scrollIntoViewIfNeeded()
  await expect(page.locator('.issue-list')).toBeInViewport({ ratio: 1 })
  await page.getByTestId('cancel').click()
  await expect(editor).toHaveValue(initial)
  await expect(page.locator('.action-status')).toHaveCount(0)
  expect(errors).toEqual([])
})
