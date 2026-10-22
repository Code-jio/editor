import path from 'node:path'

import { expect, test, type Locator, type Page } from '@playwright/test'

function separator(page: Page, side: 'left' | 'right'): Locator {
  return page.getByRole('separator', {
    name: side === 'left' ? '调整场景树宽度' : '调整 userData 面板宽度',
    exact: true,
  })
}

function panel(page: Page, side: 'left' | 'right'): Locator {
  return page.getByRole('complementary', {
    name: side === 'left' ? '场景树面板' : 'userData 检查器',
    exact: true,
  })
}

async function width(element: Locator): Promise<number> {
  const bounds = await element.boundingBox()
  expect(bounds).not.toBeNull()
  return bounds!.width
}

async function expectWidth(element: Locator, expected: number): Promise<void> {
  await expect.poll(async () => Math.abs(await width(element) - expected)).toBeLessThanOrEqual(1)
}

async function dragBy(page: Page, handle: Locator, delta: number): Promise<void> {
  await handle.hover()
  const bounds = await handle.boundingBox()
  expect(bounds).not.toBeNull()
  const x = bounds!.x + bounds!.width / 2
  const y = bounds!.y + bounds!.height / 2
  // Wait for observer installation before mouse events. An unawaited locator
  // evaluation can attach after gotpointercapture when other browsers are busy.
  const capturedPointer = await handle.evaluateHandle((element) => {
    const state = {
      pointerId: null as number | null,
      cleanup: () => element.removeEventListener('gotpointercapture', observe),
    }
    const observe = (event: Event): void => {
      state.pointerId = (event as PointerEvent).pointerId
    }
    element.addEventListener('gotpointercapture', observe, { once: true })
    return state
  })
  try {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + delta, y, { steps: 12 })
    await expect.poll(() => capturedPointer.evaluate((state) => state.pointerId)).not.toBeNull()
    const pointerId = (await capturedPointer.evaluate((state) => state.pointerId))!
    expect(await handle.evaluate((element, id) => element.hasPointerCapture(id), pointerId)).toBe(true)
    await page.mouse.up()
    expect(await handle.evaluate((element, id) => element.hasPointerCapture(id), pointerId)).toBe(false)
  } finally {
    await page.mouse.up()
    await capturedPointer.evaluate((state) => state.cleanup())
    await capturedPointer.dispose()
  }
}

async function expectUsableViewport(page: Page): Promise<void> {
  await expect.poll(() => width(page.getByRole('main', { name: '三维模型视口' })))
    .toBeGreaterThanOrEqual(320)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  for (const handle of await page.getByRole('separator').all()) {
    await expect(handle).toBeInViewport({ ratio: 1 })
  }
}

test('both inner edges resize panels and release the canvas for orbit interaction', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('./')
  for (const handle of await page.getByRole('separator').all()) {
    const grip = await handle.evaluate((element) => {
      const style = getComputedStyle(element, '::after')
      return { opacity: Number(style.opacity), height: Number.parseFloat(style.height) }
    })
    expect(grip.opacity).toBeGreaterThan(0)
    expect(grip.height).toBeGreaterThan(0)
  }
  await page.getByLabel('选择模型及依赖文件').setInputFiles(path.resolve('tests/fixtures/generated/triangle.glb'))
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型')

  const leftBefore = await width(panel(page, 'left'))
  const rightBefore = await width(panel(page, 'right'))
  await dragBy(page, separator(page, 'left'), 84)
  await expectWidth(panel(page, 'left'), leftBefore + 84)
  await expectWidth(panel(page, 'right'), rightBefore)
  await dragBy(page, separator(page, 'right'), -76)
  await expectWidth(panel(page, 'right'), rightBefore + 76)
  await expectWidth(panel(page, 'left'), leftBefore + 84)
  await expectUsableViewport(page)

  const canvas = page.locator('.model-viewport__canvas canvas')
  await expect.poll(async () => canvas.evaluate((element) => {
    const target = element as HTMLCanvasElement
    return Math.abs(target.width - target.clientWidth * 1.5) <= 1
  })).toBe(true)
  await page.locator('.scene-tree-node').filter({
    has: page.locator('.scene-tree-node__label', { hasText: /^Triangle$/u }),
  }).click()
  const resetTransform = page.locator('button[name="reset-selected-transform"]')
  await expect(resetTransform).toBeDisabled()
  await page.locator('button[name="fit-view"]').click()
  const beforeOrbit = await canvas.screenshot()
  const bounds = (await canvas.boundingBox())!
  // Start away from the model centre so this is a camera drag, not a gizmo drag.
  const start = { x: bounds.x + bounds.width * 0.7, y: bounds.y + bounds.height * 0.65 }
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(start.x - 90, start.y + 45, { steps: 12 })
  await page.mouse.up()
  await expect.poll(async () => (await canvas.screenshot()).equals(beforeOrbit)).toBe(false)
  await expect(resetTransform).toBeDisabled()
  await expectWidth(panel(page, 'left'), leftBefore + 84)
  await expectWidth(panel(page, 'right'), rightBefore + 76)
  await page.screenshot({ path: testInfo.outputPath('resized-desktop-panels.png'), fullPage: true })
  expect(errors).toEqual([])
})

test('keyboard resizing follows edge direction, respects limits and double-click resets', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.goto('./')
  const left = separator(page, 'left')
  const right = separator(page, 'right')
  await left.focus()
  await page.keyboard.press('ArrowRight')
  await expectWidth(panel(page, 'left'), 310)
  await page.keyboard.press('Shift+ArrowLeft')
  await expectWidth(panel(page, 'left'), 270)
  await page.keyboard.press('Home')
  await expectWidth(panel(page, 'left'), 240)
  await page.keyboard.press('ArrowLeft')
  await expectWidth(panel(page, 'left'), 240)
  await page.keyboard.press('End')
  await expectWidth(panel(page, 'left'), 460)
  await left.dblclick()
  await expectWidth(panel(page, 'left'), 300)

  await right.focus()
  await page.keyboard.press('ArrowLeft')
  await expectWidth(panel(page, 'right'), 390)
  await page.keyboard.press('Shift+ArrowRight')
  await expectWidth(panel(page, 'right'), 350)
  await page.keyboard.press('Home')
  await expectWidth(panel(page, 'right'), 320)
  await page.keyboard.press('ArrowRight')
  await expectWidth(panel(page, 'right'), 320)
  await page.keyboard.press('End')
  await expectWidth(panel(page, 'right'), 560)
  await right.dblclick()
  await expectWidth(panel(page, 'right'), 380)
  await expectUsableViewport(page)
})

test('drag limits preserve the canvas and narrow desktops adapt without losing wide preferences', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.goto('./')
  await dragBy(page, separator(page, 'left'), 500)
  await dragBy(page, separator(page, 'right'), -650)
  await expectWidth(panel(page, 'left'), 460)
  await expectWidth(panel(page, 'right'), 560)
  await expectUsableViewport(page)

  await page.setViewportSize({ width: 1024, height: 700 })
  await expectUsableViewport(page)
  await expect.poll(() => width(panel(page, 'left'))).toBeGreaterThanOrEqual(240)
  await expect.poll(() => width(panel(page, 'right'))).toBeGreaterThanOrEqual(320)
  for (const side of ['left', 'right'] as const) {
    const handle = separator(page, side)
    const actual = await width(panel(page, side))
    expect(Number(await handle.getAttribute('aria-valuenow'))).toBeCloseTo(actual, 0)
  }
  await page.setViewportSize({ width: 1600, height: 900 })
  await expectWidth(panel(page, 'left'), 460)
  await expectWidth(panel(page, 'right'), 560)

  await page.setViewportSize({ width: 1024, height: 700 })
  await dragBy(page, separator(page, 'left'), 600)
  await expectUsableViewport(page)
  await dragBy(page, separator(page, 'right'), -600)
  await expectUsableViewport(page)
})

test('an 800px workspace resizes its active sidebar independently of desktop widths', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('./')
  await page.getByLabel('选择模型及依赖文件').setInputFiles(path.resolve('tests/fixtures/generated/triangle.glb'))
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型')
  await page.locator('.scene-tree-node').filter({
    has: page.locator('.scene-tree-node__label', { hasText: /^Triangle$/u }),
  }).click()
  await dragBy(page, separator(page, 'left'), 30)
  await dragBy(page, separator(page, 'right'), -30)
  await expectWidth(panel(page, 'left'), 330)
  await expectWidth(panel(page, 'right'), 410)

  await page.setViewportSize({ width: 800, height: 600 })
  await expect(page.getByRole('separator')).toHaveCount(1)
  const compactBefore = await width(panel(page, 'left'))
  await dragBy(page, separator(page, 'left'), 50)
  await expectWidth(panel(page, 'left'), compactBefore + 50)
  await expectUsableViewport(page)
  await page.locator('button[name="show-inspector"]').click()
  await expect(separator(page, 'right')).toBeVisible()
  const inspectorBefore = await width(panel(page, 'right'))
  // Both compact panels have their inner edge on the right; moving right grows it.
  await dragBy(page, separator(page, 'right'), 30)
  await expectWidth(panel(page, 'right'), inspectorBefore + 30)
  const compactWidth = await width(panel(page, 'right'))
  await expectUsableViewport(page)
  await expect(page.getByTestId('apply')).toBeInViewport({ ratio: 1 })
  await expect(page.getByTestId('cancel')).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: testInfo.outputPath('resized-compact-panel.png'), fullPage: true })

  await page.setViewportSize({ width: 1440, height: 900 })
  await expectWidth(panel(page, 'left'), 330)
  await expectWidth(panel(page, 'right'), 410)
  await page.setViewportSize({ width: 800, height: 600 })
  await expectWidth(panel(page, 'right'), compactWidth)
  await separator(page, 'right').focus()
  await page.keyboard.press('ArrowLeft')
  await expectWidth(panel(page, 'right'), compactWidth - 10)
  await page.keyboard.press('End')
  await expectUsableViewport(page)
  await separator(page, 'right').dblclick()
  await expectWidth(panel(page, 'right'), Math.max(320, compactBefore))
  await expectUsableViewport(page)
})
