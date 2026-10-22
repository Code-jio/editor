import path from 'node:path'

import { expect, test } from '@playwright/test'

test('compact desktop keeps the active inspector on the left and editing actions visible', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('./')
  await page.getByLabel('选择模型及依赖文件').setInputFiles(
    path.resolve('tests/fixtures/generated/triangle.glb'),
  )
  const node = page.locator('.scene-tree-node').filter({
    has: page.locator('.scene-tree-node__label', { hasText: /^Triangle$/ }),
  }).last()
  await node.click()
  await page.locator('[data-mode="json"]').click()

  for (const size of [{ width: 900, height: 720 }, { width: 800, height: 600 }]) {
    await page.setViewportSize(size)
    await page.locator('button[name="show-inspector"]').click()
    const inspector = page.locator('.editor-shell__panel--right')
    const viewport = page.locator('section.model-viewport')
    await expect(inspector).toBeVisible()
    const inspectorBounds = await inspector.boundingBox()
    const viewportBounds = await viewport.boundingBox()
    expect(inspectorBounds).not.toBeNull()
    expect(viewportBounds).not.toBeNull()
    expect(inspectorBounds!.x + inspectorBounds!.width).toBeLessThanOrEqual(viewportBounds!.x)
    await expect(page.getByTestId('json-editor')).toBeInViewport({ ratio: 0.1 })
    await expect(page.getByTestId('apply')).toBeInViewport({ ratio: 1 })
    await expect(page.getByTestId('cancel')).toBeInViewport({ ratio: 1 })
    await expect(page.locator('button[name="add-files"]')).toBeInViewport({ ratio: 1 })
    await expect(page.locator('button[name="export-all"]')).toBeInViewport({ ratio: 1 })
  }
})
