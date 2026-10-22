import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { expect, test, type Page } from '@playwright/test'

import { acceptFixtureUnitsAsMeters } from './helpers/importUnits'

test.beforeEach(async ({ page }) => {
  await acceptFixtureUnitsAsMeters(page)
})

const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated')

async function confirmExportWarnings(page: Page): Promise<void> {
  const confirmation = page.getByRole('dialog', { name: '导出兼容性警告' })
  if (await confirmation.isVisible()) {
    await confirmation.getByRole('button', { name: '仍然导出' }).click()
  }
}

const formats = [
  'geometry/triangle-ascii.stl', 'geometry/triangle-binary.stl',
  'geometry/quad-ascii.ply', 'geometry/quad-binary.ply',
  'geometry/points-ascii.ply', 'geometry/points-binary.ply',
  'compressed/draco.glb', 'compressed/meshopt.glb',
  'compressed/meshopt-khr.glb', 'compressed/ktx2.glb',
  'cad/assembly.step', 'cad/surface.iges', 'cad/wall.ifc',
]

for (const source of formats) {
  test(`${source}: load, edit, undo, redo, export and reopen locally`, async ({ page }, testInfo) => {
    const pageErrors: string[] = []
    const externalRequests: string[] = []
    const origin = new URL(testInfo.project.use.baseURL!).origin
    page.on('pageerror', (error) => pageErrors.push(error.message))
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (/^https?:$/.test(url.protocol) && url.origin !== origin) externalRequests.push(url.href)
    })
    await page.goto('./')
    await page.getByLabel('选择模型及依赖文件').setInputFiles(path.join(fixtures, source))
    await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型', { timeout: 30_000 })
    await page.locator('.scene-tree-node:not(.scene-tree-node--root)').first().click()
    await page.locator('[data-mode="json"]').click()
    const editor = page.locator('[data-testid="json-editor"]')
    const initial = JSON.parse(await editor.inputValue()) as Record<string, unknown>
    await editor.fill(JSON.stringify({ ...initial, testedSource: source }))
    await page.locator('[data-testid="apply"]').click()
    await page.locator('button[name="undo"]').click()
    expect(JSON.parse(await editor.inputValue())).toEqual(initial)
    await page.locator('button[name="redo"]').click()
    expect(JSON.parse(await editor.inputValue())).toEqual({ ...initial, testedSource: source })
    const pendingDownload = page.waitForEvent('download')
    await page.locator('button[name="export-selected"]').click()
    await confirmExportWarnings(page)
    const download = await pendingDownload
    const bytes = await readFile((await download.path())!)
    expect(bytes.readUInt32LE(0)).toBe(0x46546c67)
    const document = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString()) as {
      nodes: { extras?: Record<string, unknown> }[]
    }
    expect(document.nodes.find((node) => node.extras?.testedSource === source)?.extras)
      .toEqual({ ...initial, testedSource: source })
    await page.locator('button[name="clear-workspace"]').click()
    await expect(page.locator('.editor-toolbar__brand small')).toHaveText('0 个模型')
    await page.getByLabel('选择模型及依赖文件').setInputFiles({
      name: 'round-trip.glb', mimeType: 'model/gltf-binary', buffer: bytes,
    })
    await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型')
    await page.getByRole('textbox', { name: '搜索场景树' }).fill('testedSource')
    await page.locator('[data-search-match="true"]').click()
    await page.locator('[data-mode="json"]').click()
    // GLTFLoader adds node.name to userData; all authored extras must survive.
    expect(JSON.parse(await editor.inputValue())).toMatchObject({ ...initial, testedSource: source })
    await expect(page.locator('button[name="undo"]')).toBeDisabled()
    if (source === 'cad/wall.ifc' || source === 'compressed/ktx2.glb') {
      await page.screenshot({ path: testInfo.outputPath('model-round-trip.png'), fullPage: true })
    }
    expect(pageErrors).toEqual([])
    expect(externalRequests).toEqual([])
  })
}

test('format help and unsupported required glTF extensions are explicit', async ({ page }, testInfo) => {
  await page.goto('./')
  await page.getByText('格式支持', { exact: true }).click()
  const help = page.getByRole('region', { name: '模型格式与插件支持' })
  await expect(help).toBeVisible()
  await expect(help).toContainText('STEP / IGES')
  await expect(help).toContainText('KTX2 / Basis')
  await page.screenshot({ path: testInfo.outputPath('import-support.png'), fullPage: true })
  await page.getByText('格式支持', { exact: true }).click()
  await page.getByLabel('选择模型及依赖文件').setInputFiles({
    name: 'required-extension.gltf', mimeType: 'model/gltf+json',
    buffer: Buffer.from(JSON.stringify({ asset: { version: '2.0' }, extensionsUsed: ['VENDOR_required_feature'], extensionsRequired: ['VENDOR_required_feature'] })),
  })
  await page.locator('.editor-toolbar button[name="toggle-queue"]').click()
  await expect(page.locator('[data-queue-item].is-failed')).toContainText('VENDOR_required_feature')
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('0 个模型')
})
