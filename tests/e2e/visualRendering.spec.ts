import path from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import { acceptFixtureUnitsAsMeters } from './helpers/importUnits'

test.beforeEach(async ({ page }) => {
  await acceptFixtureUnitsAsMeters(page)
})

async function expectResolution(page: Page, ratio: number): Promise<void> {
  await expect.poll(async () => page.locator('.model-viewport__canvas canvas').evaluate((canvas, scale) => {
    const element = canvas as HTMLCanvasElement
    const rect = element.getBoundingClientRect()
    return Math.abs(element.width - Math.floor(rect.width * scale)) <= 1
      && Math.abs(element.height - Math.floor(rect.height * scale)) <= 1
  }, ratio)).toBe(true)
}

test('retains workspace and CSS layout while display density changes repeatedly', async ({ page, context }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('./')
  await page.getByLabel('选择模型及依赖文件').setInputFiles(path.resolve('tests/fixtures/generated/point-cloud/colored-ascii.pcd'))
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型')
  await expectResolution(page, 1.5)
  const canvas = page.locator('.model-viewport__canvas canvas')
  const initialBounds = await canvas.boundingBox()
  const session = await context.newCDPSession(page)
  try {
    for (const [deviceScaleFactor, renderScale] of [[2, 2], [1.25, 1.5], [1, 1.5]]) {
      await session.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor, mobile: false })
      await expect.poll(() => page.evaluate(() => window.devicePixelRatio)).toBe(deviceScaleFactor)
      // CDP changes DPR without emitting the screen/zoom events that a real
      // window receives. Exercise that event path explicitly at unchanged size.
      await page.evaluate(() => window.dispatchEvent(new Event('resize')))
      await expectResolution(page, renderScale!)
      expect(await canvas.boundingBox()).toEqual(initialBounds)
      await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型')
    }
    expect(errors).toEqual([])
  } finally {
    await session.send('Emulation.clearDeviceMetricsOverride')
    await session.detach()
  }
})

test('restores the point-cloud viewport after a real WebGL context loss', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  await page.goto('./')
  await page.getByLabel('选择模型及依赖文件').setInputFiles(path.resolve('tests/fixtures/generated/point-cloud/colored-ascii.pcd'))
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型')
  await page.locator('.scene-tree-node:not(.scene-tree-node--root)').first().click()
  await page.locator('[data-mode="json"]').click()
  const metadata = await page.getByTestId('json-editor').inputValue()
  const canvas = page.locator('.model-viewport__canvas canvas')
  const restoreContext = await canvas.evaluateHandle((element) => {
    const gl = (element as HTMLCanvasElement).getContext('webgl2')!
    const extension = gl.getExtension('WEBGL_lose_context')
    if (extension === null) throw new Error('Test requires WEBGL_lose_context.')
    extension.loseContext()
    return extension
  })
  await expect.poll(() => canvas.evaluate((element) => (element as HTMLCanvasElement).getContext('webgl2')!.isContextLost())).toBe(true)
  await restoreContext.evaluate((extension) => extension.restoreContext())
  await restoreContext.dispose()
  await expect.poll(() => canvas.evaluate((element) => (element as HTMLCanvasElement).getContext('webgl2')!.isContextLost())).toBe(false)
  await expectResolution(page, 1.5)
  await expect(page.getByTestId('json-editor')).toHaveValue(metadata)
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型')
  await expect(page.locator('button[name="transform-translate"]')).toBeEnabled()
  await page.locator('button[name="fit-view"]').click()
  expect(errors).toEqual([])
})
