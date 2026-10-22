import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { expect, test } from '@playwright/test'

import { acceptFixtureUnitsAsMeters } from './helpers/importUnits'

test.beforeEach(async ({ page }) => {
  await acceptFixtureUnitsAsMeters(page)
})

const sources = [
  'point-cloud/colored-ascii.pcd', 'point-cloud/colored-binary.pcd',
  'point-cloud/colored-compressed.pcd', 'point-cloud/colored.xyz',
  'point-cloud/plain.xyz', 'point-cloud/scan.pts', 'point-cloud/georeferenced.xyz',
  'pointcloud/georeferenced.las', 'pointcloud/georeferenced.laz', 'pointcloud/legacy.laz',
]

for (const source of sources) {
  test(`${source}: companion userData, point attributes, history and GLB round trip`, async ({ page }, testInfo) => {
    const errors: string[] = []
    const external: string[] = []
    const origin = new URL(testInfo.project.use.baseURL!).origin
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (/^https?:$/u.test(url.protocol) && url.origin !== origin) external.push(url.href)
    })
    await page.goto('./')
    const name = path.basename(source)
    await page.getByLabel('选择模型及依赖文件').setInputFiles([
      { name, mimeType: 'application/octet-stream', buffer: await readFile(path.resolve('tests/fixtures/generated', source)) },
      { name: `${name}.userdata.json`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ assetId: 'SURVEY-42', business: { owner: '测绘组', reviewed: false } })) },
    ])
    await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型', { timeout: 30_000 })
    await expect(page.locator('.model-status-bar__primary-metrics dt', { hasText: /^点$/u })).toBeVisible()
    await page.locator('.scene-tree-node:not(.scene-tree-node--root)').first().click()
    await expect(page.locator('button[name="transform-translate"]')).toBeEnabled()
    await page.locator('[data-mode="json"]').click()
    const editor = page.getByTestId('json-editor')
    const initial = JSON.parse(await editor.inputValue()) as Record<string, unknown>
    expect(initial).toMatchObject({ assetId: 'SURVEY-42', pointCloud: expect.any(Object), business: { owner: '测绘组', reviewed: false } })
    const changed = { ...initial, business: { owner: '测绘组', reviewed: true } }
    await editor.fill(JSON.stringify(changed))
    await page.getByTestId('apply').click()
    await page.locator('button[name="undo"]').click()
    expect(JSON.parse(await editor.inputValue())).toEqual(initial)
    await page.locator('button[name="redo"]').click()
    expect(JSON.parse(await editor.inputValue())).toEqual(changed)

    const pending = page.waitForEvent('download')
    await page.locator('button[name="export-selected"]').click()
    const confirmation = page.getByRole('dialog', { name: '导出兼容性警告' })
    if (await confirmation.isVisible()) await confirmation.getByRole('button', { name: '仍然导出' }).click()
    const download = await pending
    const data = await readFile((await download.path())!)
    const json = JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)).toString()) as {
      nodes: { extras?: Record<string, unknown> }[]
      meshes: { primitives: { mode: number, attributes: Record<string, number> }[] }[]
      accessors: { componentType: number, count: number }[]
    }
    expect(json.nodes.some((node) => node.extras?.assetId === 'SURVEY-42')).toBe(true)
    const primitive = json.meshes[0]!.primitives[0]!
    expect(primitive.mode).toBe(0)
    const count = (initial.pointCloud as { pointCount: number }).pointCount
    for (const accessor of Object.values(primitive.attributes)) {
      expect(json.accessors[accessor]!.count).toBe(count)
      expect([5120, 5121, 5122, 5123, 5126]).toContain(json.accessors[accessor]!.componentType)
    }
    if (/\.la[sz]$/u.test(source)) {
      expect(primitive.attributes).toHaveProperty('_USER_DATA')
      expect(primitive.attributes).toHaveProperty('_CLASSIFICATION')
      expect(primitive.attributes).toHaveProperty('_INTENSITY')
    }
    await page.locator('button[name="clear-workspace"]').click()
    await expect(page.locator('.editor-toolbar__brand small')).toHaveText('0 个模型')
    await page.getByLabel('选择模型及依赖文件').setInputFiles({ name: 'points-roundtrip.glb', mimeType: 'model/gltf-binary', buffer: data })
    await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型')
    await page.getByLabel('搜索场景树').fill('assetId')
    await page.locator('[data-search-match="true"]').click()
    await page.locator('[data-mode="json"]').click()
    expect(JSON.parse(await editor.inputValue())).toMatchObject(changed)
    await expect(page.locator('.model-status-bar__primary-metrics dt', { hasText: /^点$/u })).toBeVisible()
    expect(errors).toEqual([])
    expect(external).toEqual([])
  })
}

test('invalid companion metadata fails only its import and never enters the scene', async ({ page }) => {
  await page.goto('./')
  await page.getByLabel('选择模型及依赖文件').setInputFiles([
    { name: 'invalid.xyz', mimeType: 'text/plain', buffer: Buffer.from('0 0 0\n1 1 1') },
    { name: 'invalid.xyz.userdata.json', mimeType: 'application/json', buffer: Buffer.from('[]') },
    { name: 'valid.xyz', mimeType: 'text/plain', buffer: Buffer.from('0 0 0\n1 1 1') },
    { name: 'valid.xyz.userdata.json', mimeType: 'application/json', buffer: Buffer.from('{"assetId":"GOOD"}') },
  ])
  await page.locator('.editor-toolbar button[name="toggle-queue"]').click()
  await expect(page.locator('[data-queue-item].is-failed')).toContainText('userData')
  await expect(page.locator('[data-queue-item].is-succeeded')).toContainText('valid.xyz')
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型')
  await page.getByLabel('搜索场景树').fill('assetId')
  await expect(page.locator('[data-search-match="true"]')).toHaveCount(1)
})
