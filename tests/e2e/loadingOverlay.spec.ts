import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { expect, test, type Page } from '@playwright/test'

interface FileReadGate {
  started: string[]
  completed: string[]
  releases: Map<string, () => void>
}

async function gateFileReads(page: Page, names: string[]): Promise<void> {
  await page.evaluate((fileNames) => {
    const original = Blob.prototype.arrayBuffer
    const state: FileReadGate = { started: [], completed: [], releases: new Map() }
    Object.defineProperty(Blob.prototype, 'arrayBuffer', {
      configurable: true,
      value: async function controlledFileRead(this: Blob): Promise<ArrayBuffer> {
        const name = this instanceof File ? this.name : ''
        if (fileNames.includes(name)) {
          state.started.push(name)
          await new Promise<void>((resolve) => { state.releases.set(name, resolve) })
        }
        const result = await Reflect.apply(original, this, []) as ArrayBuffer
        if (fileNames.includes(name)) state.completed.push(name)
        return result
      },
    })
    Reflect.set(window, '__modelLoadingFileReadGate', state)
  }, names)
}

async function waitForFileRead(page: Page, name: string): Promise<void> {
  await expect.poll(() => page.evaluate((fileName) => {
    const state = Reflect.get(window, '__modelLoadingFileReadGate') as FileReadGate
    return state.started.includes(fileName)
  }, name)).toBe(true)
}

async function releaseFileRead(page: Page, name: string): Promise<void> {
  await page.evaluate((fileName) => {
    const state = Reflect.get(window, '__modelLoadingFileReadGate') as FileReadGate
    const release = state.releases.get(fileName)
    if (release === undefined) throw new Error(`File read has not started: ${fileName}`)
    state.releases.delete(fileName)
    release()
  }, name)
}

async function modelFile(name: string, source = 'triangle.glb') {
  return {
    name,
    mimeType: 'model/gltf-binary',
    buffer: await readFile(path.resolve('tests/fixtures/generated', source)),
  }
}

test('single model shows a viewport-only loading mask until its actual read completes', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('./')
  await gateFileReads(page, ['single.glb'])
  await page.getByLabel('选择模型及依赖文件').setInputFiles(await modelFile('single.glb'))
  await waitForFileRead(page, 'single.glb')

  const overlay = page.locator('.model-loading-overlay')
  await expect(overlay).toBeVisible()
  await expect(overlay).toContainText('正在加载模型')
  await expect(overlay.locator('.model-loading-overlay__file')).toHaveText('single.glb')
  await expect(overlay.locator('.model-loading-overlay__count')).toHaveCount(0)
  const progress = page.getByRole('progressbar', { name: '模型加载进度', exact: true })
  await expect(progress).toBeVisible()
  expect(await progress.getAttribute('aria-valuenow')).toBeNull()
  await expect(page.locator('.model-viewport')).toHaveAttribute('inert', '')
  await expect(page.locator('.model-viewport')).toHaveClass(/model-viewport--disabled/u)
  await expect(page.locator('button[name="add-files"]')).toBeEnabled()
  await expect(page.locator('button[name="clear-workspace"]')).toBeEnabled()
  await expect(page.locator('.editor-toolbar button[name="toggle-queue"]')).toBeEnabled()

  const maskBox = await overlay.boundingBox()
  const viewportBox = await page.locator('.model-viewport').boundingBox()
  const toolbarBox = await page.locator('.editor-toolbar').boundingBox()
  expect(maskBox).not.toBeNull()
  expect(viewportBox).not.toBeNull()
  expect(toolbarBox).not.toBeNull()
  expect(maskBox!.x).toBeCloseTo(viewportBox!.x, 0)
  expect(maskBox!.y).toBeCloseTo(viewportBox!.y, 0)
  expect(maskBox!.width).toBeCloseTo(viewportBox!.width, 0)
  expect(maskBox!.height).toBeCloseTo(viewportBox!.height, 0)
  expect(maskBox!.y).toBeGreaterThanOrEqual(toolbarBox!.y + toolbarBox!.height)
  await page.screenshot({ path: testInfo.outputPath('single-model-loading.png'), fullPage: true })

  await releaseFileRead(page, 'single.glb')
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型')
  await expect(overlay).toHaveCount(0)
  await expect(page.locator('.model-viewport')).not.toHaveAttribute('inert', '')
  await expect(page.locator('.model-viewport')).not.toHaveClass(/model-viewport--disabled/u)
  expect(errors).toEqual([])
})

test('multiple models keep processed counts while another batch is appended', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('./')
  await gateFileReads(page, ['first.glb', 'second.glb', 'appended.glb'])
  await page.getByLabel('选择模型及依赖文件').setInputFiles([
    await modelFile('first.glb'), await modelFile('second.glb'),
  ])
  await waitForFileRead(page, 'first.glb')
  const overlay = page.locator('.model-loading-overlay')
  const count = overlay.locator('.model-loading-overlay__count')
  await expect(count).toHaveText('已处理 0 / 2')
  await expect(overlay.locator('.model-loading-overlay__file')).toHaveText('first.glb')

  // The toolbar stays usable while the viewport is masked.
  const chooser = page.waitForEvent('filechooser')
  await page.locator('button[name="add-files"]').click()
  await (await chooser).setFiles(await modelFile('appended.glb'))
  await expect(count).toHaveText('已处理 0 / 3')
  await releaseFileRead(page, 'first.glb')
  await waitForFileRead(page, 'second.glb')
  await expect(count).toHaveText('已处理 1 / 3')
  await expect(overlay.locator('.model-loading-overlay__file')).toHaveText('second.glb')
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型')
  await page.screenshot({ path: testInfo.outputPath('multiple-model-loading.png'), fullPage: true })
  await releaseFileRead(page, 'second.glb')
  await waitForFileRead(page, 'appended.glb')
  await expect(count).toHaveText('已处理 2 / 3')
  await expect(overlay.locator('.model-loading-overlay__file')).toHaveText('appended.glb')
  await releaseFileRead(page, 'appended.glb')
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('3 个模型')
  await expect(overlay).toHaveCount(0)
  expect(errors).toEqual([])
})

test('clearing the workspace immediately dismisses the mask and rejects a late file read', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('./')
  await gateFileReads(page, ['cancelled.glb'])
  await page.getByLabel('选择模型及依赖文件').setInputFiles([
    await modelFile('cancelled.glb'), await modelFile('never-started.glb'),
  ])
  await waitForFileRead(page, 'cancelled.glb')
  await expect(page.locator('.model-loading-overlay')).toBeVisible()
  await page.locator('button[name="clear-workspace"]').click()
  await expect(page.locator('.model-loading-overlay')).toHaveCount(0)
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('0 个模型')

  await releaseFileRead(page, 'cancelled.glb')
  await expect.poll(() => page.evaluate(() => {
    const state = Reflect.get(window, '__modelLoadingFileReadGate') as FileReadGate
    return state.completed.includes('cancelled.glb')
  })).toBe(true)
  await expect(page.locator('.model-status-bar__state')).toHaveText('等待加载模型')
  await expect(page.locator('.model-loading-overlay')).toHaveCount(0)
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('0 个模型')
  await page.locator('.editor-toolbar button[name="toggle-queue"]').click()
  await expect(page.locator('[data-queue-item].is-loading, [data-queue-item].is-queued, [data-queue-item].is-succeeded')).toHaveCount(0)
  await expect(page.locator('[data-queue-item].is-cancelled')).toHaveCount(1)
  expect(errors).toEqual([])
})

test('a failed model dismisses the loading mask and keeps its actionable error visible', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('./')
  await gateFileReads(page, ['broken.glb'])
  await page.getByLabel('选择模型及依赖文件').setInputFiles(await modelFile('broken.glb', 'broken.glb'))
  await waitForFileRead(page, 'broken.glb')
  await expect(page.locator('.model-loading-overlay')).toBeVisible()
  await releaseFileRead(page, 'broken.glb')
  await expect(page.locator('.model-loading-overlay')).toHaveCount(0)
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('0 个模型')
  await expect(page.locator('.model-status-bar__state')).toHaveText('1 项加载失败')
  await page.locator('.editor-toolbar button[name="toggle-queue"]').click()
  const failed = page.locator('[data-queue-item].is-failed')
  await expect(failed).toContainText('broken.glb')
  await failed.getByText('查看错误', { exact: true }).click()
  await expect(failed.locator('.model-load-queue__details strong')).toBeVisible()
  await expect(failed.getByRole('button', { name: '重试', exact: true })).toBeEnabled()
  expect(errors).toEqual([])
})
