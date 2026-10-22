import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'

const fixtureRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated/cad')

test('loads local CAD/BIM decoders lazily, displays three formats and exports GLB', async ({ page, context, baseURL }, testInfo) => {
  const pageErrors: Error[] = []
  const decoderRequests: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error))
  context.on('request', (request) => {
    const url = new URL(request.url())
    // Vite's ?url modules return a URL string; they are not decoder downloads.
    if (!url.searchParams.has('url') && /\/(?:occt-import-js|web-ifc)[^/]*\.(?:js|wasm)$/u.test(url.pathname)) decoderRequests.push(url.href)
  })
  await page.goto('./')
  await expect(page.getByRole('heading', { name: 'Model Metadata Workbench' })).toBeAttached()
  await expect(page.locator('.model-viewport canvas')).toBeVisible()
  expect(decoderRequests).toEqual([])
  await page.getByLabel('选择模型及依赖文件', { exact: true }).setInputFiles([
    path.join(fixtureRoot, 'assembly.step'),
    path.join(fixtureRoot, 'surface.iges'),
    path.join(fixtureRoot, 'wall.ifc'),
  ])
  await page.locator('.editor-toolbar button[name="toggle-queue"]').click()
  await expect(page.locator('[data-queue-item].is-succeeded')).toHaveCount(3, { timeout: 30_000 })
  await expect(page.locator('[data-queue-item].is-failed')).toHaveCount(0)
  expect(decoderRequests.some((url) => url.includes('occt-import-js'))).toBe(true)
  expect(decoderRequests.some((url) => url.includes('web-ifc'))).toBe(true)
  const base = new URL(baseURL!)
  for (const url of decoderRequests) {
    expect(new URL(url).origin).toBe(base.origin)
    expect(new URL(url).pathname.startsWith(base.pathname)).toBe(true)
  }
  await page.locator('button[name="fit-view"]').click()
  const screenshot = testInfo.outputPath('cad-viewport.png')
  await page.locator('.model-viewport').screenshot({ path: screenshot })
  await testInfo.attach('CAD/BIM viewport', { path: screenshot, contentType: 'image/png' })
  const downloadPromise = page.waitForEvent('download')
  await page.locator('button[name="export-all"]').click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/\.glb$/u)
  const binary = await readFile((await download.path())!)
  expect(binary.readUInt32LE(0)).toBe(0x46546c67)
  expect(binary.readUInt32LE(4)).toBe(2)
  expect(pageErrors).toEqual([])
})
