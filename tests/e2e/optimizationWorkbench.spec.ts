import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import { expect, test, type Page } from '@playwright/test'

import type { OptimizationJob } from '../../src/types/optimization'
import { optimizationFixture, readGlbJson } from './helpers/optimizationFixture'

// This cross-repository acceptance suite is opt-in. Start sharpGLTF's local
// service, then set this to the editor URL (normally http://127.0.0.1:4173).
const optimizationUrl = process.env.OPTIMIZATION_E2E_URL
test.skip(!optimizationUrl, 'Set OPTIMIZATION_E2E_URL and start the local sharpGLTF optimization service.')
test.setTimeout(150_000)
test.use({ actionTimeout: 10_000 })

const editedMetadata = {
  assetId: 'edited-part-42', units: 'business-unit',
  review: { approved: true, comment: '保留 userData 与模型身份' }, samples: [1, 2, 3],
}

async function selectGrid(page: Page): Promise<void> {
  const search = page.getByRole('textbox', { name: '搜索场景树' })
  await search.fill('OptimizationGrid')
  await page.locator('.scene-tree-node').filter({
    has: page.locator('.scene-tree-node__label', { hasText: /^OptimizationGrid$/ }),
  }).last().click()
  await search.fill('')
}

async function properties(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: '模型检查器' }).getByRole('button', { name: '属性', exact: true }).click()
  await page.locator('[data-mode="json"]').click()
}

async function optimization(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: '模型检查器' }).getByRole('button', { name: '优化', exact: true }).click()
}

async function expectMetadata(page: Page, metadata: Record<string, unknown>): Promise<void> {
  await expect.poll(async () => JSON.parse(await page.getByTestId('json-editor').inputValue())).toEqual(metadata)
}

async function completedPreview(page: Page, action: () => Promise<void>): Promise<OptimizationJob> {
  const responsePromise = page.waitForResponse(async (response) => {
    if (response.request().method() !== 'GET' || response.status() !== 200
      || !/\/api\/optimization\/jobs\/[^/]+$/.test(new URL(response.url()).pathname)) return false
    const job = await response.json() as OptimizationJob
    return ['completed', 'failed', 'cancelled'].includes(job.status)
  }, { timeout: 60_000 })
  await action()
  const alert = page.getByTestId('optimization-panel').getByRole('alert')
  const response = await Promise.race([
    responsePromise,
    alert.waitFor({ state: 'visible', timeout: 60_000 }).then(async () => {
      throw new Error(`Optimization UI failed: ${await alert.textContent()}`)
    }),
  ])
  const job = await response.json() as OptimizationJob
  expect(job.status, job.error).toBe('completed')
  await expect(page.getByTestId('optimization-panel').getByRole('button', { name: '应用到模型', exact: true })).toBeEnabled({ timeout: 60_000 })
  expect(job.result).toBeDefined()
  return job
}

async function downloadBytes(page: Page, action: () => Promise<void>): Promise<Buffer> {
  const downloadPromise = page.waitForEvent('download')
  await action()
  const target = await (await downloadPromise).path()
  expect(target).not.toBeNull()
  return readFile(target!)
}

async function expectDimensions(page: Page): Promise<void> {
  const detailsButton = page.getByRole('button', { name: '对象详情' })
  if (await detailsButton.getAttribute('aria-expanded') !== 'true') await detailsButton.click()
  const dimensions = await page.getByTestId('model-dimensions').textContent()
  const values = dimensions!.replace(' m', '').split(' × ').map(Number)
  expect(values).toHaveLength(3)
  for (const [index, expected] of [2, 1, 0.5].entries()) expect(Math.abs(values[index]! - expected)).toBeLessThan(0.001)
  await detailsButton.click()
}

async function loadAndEdit(page: Page, format: 'glb' | 'gltf'): Promise<Record<string, unknown>> {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(optimizationUrl!)
  await page.getByLabel('选择模型及依赖文件').setInputFiles(optimizationFixture(format))
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型')
  await selectGrid(page)
  await properties(page)
  const original = JSON.parse(await page.getByTestId('json-editor').inputValue()) as Record<string, unknown>
  await expectDimensions(page)
  await page.getByTestId('json-editor').fill(JSON.stringify(editedMetadata))
  await page.getByTestId('apply').click()
  await expect(page.getByTestId('apply')).toBeDisabled()
  await expectMetadata(page, editedMetadata)
  return original
}

for (const format of ['glb', 'gltf'] as const) {
  test(`${format}: edited baseline -> real optimization -> preview -> apply/history -> exact artifact -> reimport`, async ({ page }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const original = await loadAndEdit(page, format)
    await optimization(page)
    const panel = page.getByTestId('optimization-panel')
    const first = await completedPreview(page, () => panel.getByRole('button', { name: '开始优化', exact: true }).click())
    expect(first.result!.before.triangles).toBe(800)
    expect(first.result!.after.triangles).toBeLessThan(800)
    expect(first.result!.after.points).toBe(3)
    expect(first.result!.after.lines).toBe(1)
    expect(first.result!.after.textures).toBe(1)

    const second = await completedPreview(page, async () => {
      await panel.getByTestId('optimization-ratio').press('Home')
    })
    expect(second.jobId).not.toBe(first.jobId)
    expect(second.result!.before).toEqual(first.result!.before)
    expect(second.result!.after.triangles).toBeLessThanOrEqual(first.result!.after.triangles)
    expect(second.result!.after.points).toBe(3)
    expect(second.result!.after.lines).toBe(1)

    const views = panel.getByRole('group', { name: '优化预览视图' })
    for (const name of ['原始', '优化后', '对比']) {
      await views.getByRole('button', { name, exact: true }).click()
      await expect(views.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true')
    }
    const displays = panel.getByRole('group', { name: '优化显示模式' })
    const canvas = page.locator('.model-viewport__canvas canvas')
    const materialImage = await canvas.screenshot()
    await displays.getByRole('button', { name: '线框', exact: true }).click()
    await expect(displays.getByRole('button', { name: '线框', exact: true })).toHaveAttribute('aria-pressed', 'true')
    const wireframeImage = await canvas.screenshot()
    expect(wireframeImage.equals(materialImage)).toBe(false)
    await page.screenshot({ path: testInfo.outputPath(`${format}-split-wireframe.png`), fullPage: true })
    await displays.getByRole('button', { name: '顶点', exact: true }).click()
    expect((await canvas.screenshot()).equals(wireframeImage)).toBe(false)
    await displays.getByRole('button', { name: '材质', exact: true }).click()
    await views.getByRole('button', { name: '优化后', exact: true }).click()
    await panel.getByRole('button', { name: '应用到模型', exact: true }).click()
    await expect(panel.getByRole('button', { name: '已应用', exact: true })).toBeDisabled()
    const bytes = await downloadBytes(page, () => panel.getByRole('button', { name: '下载 GLB', exact: true }).click())
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(second.result!.sha256)
    expect(bytes.length).toBe(second.result!.byteLength)
    const json = readGlbJson(bytes)
    expect(json.nodes.find((node) => node.name === 'OptimizationGrid')?.extras).toEqual(editedMetadata)
    expect(json.extensionsRequired).toContain('KHR_draco_mesh_compression')
    expect(JSON.stringify(json)).not.toContain('__editor_optimization_id__')

    await properties(page)
    await expectMetadata(page, editedMetadata)
    await expectDimensions(page)
    const triangles = page.locator('.model-status-bar__primary-metrics dt', { hasText: '三角面' }).locator('+ dd')
    await expect(triangles).toHaveText(second.result!.after.triangles.toLocaleString('zh-CN'))
    await page.locator('button[name="undo"]').click()
    await expect(triangles).toHaveText('800')
    await expectMetadata(page, editedMetadata)
    await page.locator('button[name="undo"]').click()
    await expectMetadata(page, original)
    await expect(page.locator('button[name="undo"]')).toBeDisabled()
    await page.locator('button[name="redo"]').click()
    await expectMetadata(page, editedMetadata)
    await page.locator('button[name="redo"]').click()
    await expectMetadata(page, editedMetadata)
    await expect(triangles).toHaveText(second.result!.after.triangles.toLocaleString('zh-CN'))
    await expectDimensions(page)

    const editorExport = await downloadBytes(page, () => page.locator('button[name="export-selected"]').click())
    expect(readGlbJson(editorExport).nodes.find((node) => node.name === 'OptimizationGrid')?.extras).toEqual(editedMetadata)
    await page.locator('button[name="clear-workspace"]').click()
    await expect(page.locator('.editor-toolbar__brand small')).toHaveText('0 个模型')
    await page.getByLabel('选择模型及依赖文件').setInputFiles({ name: 'optimized-reimport.glb', mimeType: 'model/gltf-binary', buffer: bytes })
    await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型')
    await selectGrid(page)
    await properties(page)
    await expectMetadata(page, editedMetadata)
    await expectDimensions(page)
    await page.screenshot({ path: testInfo.outputPath(`${format}-round-trip.png`), fullPage: true })
    expect(errors).toEqual([])
  })
}

for (const mode of ['uastc', 'etc1s'] as const) test(`KTX2 ${mode}: preview, applied model and downloaded artifact use the actual encoder output`, async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await loadAndEdit(page, 'glb')
  await optimization(page)
  const capabilities = await page.request.get(new URL('/api/optimization/capabilities', optimizationUrl!).toString())
  expect(capabilities.ok()).toBe(true)
  const caps = await capabilities.json() as { ktx2Available: boolean }
  test.skip(!caps.ktx2Available, 'Local KTX2 encoder is unavailable.')
  const panel = page.getByTestId('optimization-panel')
  await panel.getByRole('button', { name: '检查优化服务', exact: true }).click()
  await expect(panel.locator('option[value="ktx2"]')).not.toBeDisabled()
  await panel.getByLabel('纹理格式', { exact: true }).selectOption('ktx2')
  await panel.getByLabel('KTX2 模式', { exact: true }).selectOption(mode)
  await panel.getByLabel('纹理最大尺寸', { exact: true }).selectOption('128')
  const job = await completedPreview(page, () => panel.getByRole('button', { name: '开始优化', exact: true }).click())
  expect(job.result!.after.textures).toBe(1)
  await page.screenshot({ path: testInfo.outputPath(`${mode}-ktx2-real-preview.png`), fullPage: true })
  await panel.getByRole('button', { name: '应用到模型', exact: true }).click()
  const bytes = await downloadBytes(page, () => panel.getByRole('button', { name: '下载 GLB', exact: true }).click())
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(job.result!.sha256)
  const json = readGlbJson(bytes)
  expect(json.images?.map((image) => image.mimeType)).toContain('image/ktx2')
  expect(json.extensionsRequired).toContain('KHR_texture_basisu')
  expect(json.nodes.find((node) => node.name === 'OptimizationGrid')?.extras).toEqual(editedMetadata)
  await properties(page)
  await expectMetadata(page, editedMetadata)
  await expectDimensions(page)
  await page.locator('button[name="undo"]').click()
  await page.locator('button[name="redo"]').click()
  await expectMetadata(page, editedMetadata)
  expect(errors).toEqual([])
})

test('pagehide releases the real optimization session while preserving the editable workspace', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await loadAndEdit(page, 'glb')
  await optimization(page)
  const panel = page.getByTestId('optimization-panel')
  const job = await completedPreview(page, () => panel.getByRole('button', { name: '开始优化', exact: true }).click())
  const api = new URL('/api/optimization/', optimizationUrl!)
  const caps = await (await page.request.get(new URL('capabilities', api).toString())).json() as { sessionToken: string }
  const headers = { 'X-Optimization-Token': caps.sessionToken }
  const jobUrl = new URL(`jobs/${job.jobId}`, api).toString()
  expect((await page.request.get(jobUrl, { headers })).status()).toBe(200)

  const deletion = page.waitForResponse((response) => response.request().method() === 'DELETE'
    && /\/api\/optimization\/assets\/[^/]+$/.test(new URL(response.url()).pathname))
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
  expect((await deletion).ok()).toBe(true)
  await expect.poll(async () => (await page.request.get(jobUrl, { headers })).status()).toBe(404)
  await expect(panel.getByRole('button', { name: '开始优化', exact: true })).toBeEnabled()
  await expect(panel.getByRole('region', { name: '优化前后统计' })).toHaveCount(0)
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型')
  await expect(page.locator('.model-status-bar__primary-metrics dt', { hasText: '三角面' }).locator('+ dd')).toHaveText('800')
  await properties(page)
  await expectMetadata(page, editedMetadata)
  await expectDimensions(page)
  expect(errors).toEqual([])
})
