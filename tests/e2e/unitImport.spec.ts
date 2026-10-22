import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { expect, test, type Locator, type Page } from '@playwright/test'

import { confirmImportUnit } from './helpers/importUnits'

type BrowserFile = { name: string, mimeType: string, buffer: Buffer }

function stlFile(name: string, size: readonly [number, number, number]): BrowserFile {
  const [x, y, z] = size
  return {
    name,
    mimeType: 'model/stl',
    buffer: Buffer.from(`solid units\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex ${x} 0 0\nvertex 0 ${y} ${z}\nendloop\nendfacet\nendsolid units\n`),
  }
}

function xyzFile(name: string, size: readonly [number, number, number]): BrowserFile {
  const [x, y, z] = size
  return { name, mimeType: 'text/plain', buffer: Buffer.from(`0 0 0\n${x} 0 0\n0 ${y} ${z}\n`) }
}

function meterGlb(): BrowserFile {
  const binary = Buffer.alloc(36)
  ;[0, 0, 0, 2, 0, 0, 0, 1, 0.5].forEach((value, index) => binary.writeFloatLE(value, index * 4))
  const json = Buffer.from(JSON.stringify({
    asset: { version: '2.0', generator: 'Owned unit conversion browser fixture' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'MeterTriangle' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: binary.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [2, 1, 0.5] }],
  }))
  const paddedJson = Buffer.alloc(Math.ceil(json.length / 4) * 4, 0x20)
  json.copy(paddedJson)
  const header = Buffer.alloc(20)
  header.writeUInt32LE(0x46546c67, 0)
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(12 + 8 + paddedJson.length + 8 + binary.length, 8)
  header.writeUInt32LE(paddedJson.length, 12)
  header.writeUInt32LE(0x4e4f534a, 16)
  const binaryHeader = Buffer.alloc(8)
  binaryHeader.writeUInt32LE(binary.length, 0)
  binaryHeader.writeUInt32LE(0x004e4942, 4)
  return { name: 'meter-reference.glb', mimeType: 'model/gltf-binary', buffer: Buffer.concat([header, paddedJson, binaryHeader, binary]) }
}

async function centimeterFbx(): Promise<BrowserFile[]> {
  const directory = path.resolve('tests/fixtures/generated/fbx')
  const source = (await readFile(path.join(directory, 'model.fbx'), 'utf8'))
    .replace('a: -0.5,-0.5,0,0.5,-0.5,0,0,0.5,0', 'a: 0,0,0,200,0,0,0,100,50')
  return [
    { name: 'centimeter.fbx', mimeType: 'application/octet-stream', buffer: Buffer.from(source) },
    { name: 'checker.png', mimeType: 'image/png', buffer: await readFile(path.join(directory, 'textures/checker.png')) },
  ]
}

async function expectModelCount(page: Page, count: number): Promise<void> {
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText(`${count} 个模型`)
}

async function selectModelDetails(page: Page, fileName: string): Promise<Locator> {
  await page.locator('.scene-tree-node').filter({
    has: page.locator('.scene-tree-node__source', { hasText: fileName }),
  }).click()
  const toggle = page.getByRole('button', { name: '对象详情' })
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  const details = page.locator('.object-details')
  await expect(details).toBeVisible()
  return details
}

async function expectDimensions(details: Locator, value: string): Promise<void> {
  await expect(details.locator('dt').filter({ hasText: /^实际尺寸/u }).locator('+ dd')).toHaveText(value)
}

test('millimetre STL, millimetre point cloud, declared-centimetre FBX and metre GLB share physical dimensions', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('./')
  await page.getByLabel('选择模型及依赖文件').setInputFiles([
    stlFile('millimeter.stl', [2000, 1000, 500]),
    xyzFile('millimeter.xyz', [2000, 1000, 500]),
    ...await centimeterFbx(),
    meterGlb(),
  ])
  const dialog = page.getByRole('dialog', { name: '确认模型单位' })
  await expect(dialog.getByLabel('源单位', { exact: true })).toHaveValue('')
  await expect(dialog.getByRole('button', { name: '按此单位加载' })).toBeDisabled()
  await expect(dialog.getByLabel('此批次其余文件使用相同单位')).not.toBeChecked()
  await confirmImportUnit(page, 'millimeter.stl', 'mm', { expectedDimensions: '2 × 1 × 0.5 m' })
  await confirmImportUnit(page, 'millimeter.xyz', 'mm', { expectedDimensions: '2 × 1 × 0.5 m' })
  await expectModelCount(page, 4)
  await expect(dialog).not.toBeVisible()
  for (const [fileName, sourceUnit, scale] of [
    ['millimeter.stl', '毫米 (mm) · 手动指定', '0.001'],
    ['millimeter.xyz', '毫米 (mm) · 手动指定', '0.001'],
    ['centimeter.fbx', '厘米 (cm) · 文件声明', '0.01'],
    ['meter-reference.glb', '米 (m) · 文件声明', '1'],
  ]) {
    const details = await selectModelDetails(page, fileName!)
    await expectDimensions(details, '2 × 1 × 0.5 m')
    await expect(details.locator('dt', { hasText: /^源单位$/u }).locator('+ dd')).toHaveText(sourceUnit!)
    await expect(details.locator('dt', { hasText: /^导入缩放$/u }).locator('+ dd')).toContainText(`× ${scale}`)
  }
  await page.screenshot({ path: testInfo.outputPath('matching-physical-dimensions.png'), fullPage: true })
  expect(errors).toEqual([])
})

test('a chosen batch unit applies to remaining files, never to another batch', async ({ page }) => {
  await page.goto('./')
  await page.getByLabel('选择模型及依赖文件').setInputFiles([
    stlFile('batch-centimeter.stl', [200, 100, 50]),
    xyzFile('batch-centimeter.xyz', [200, 100, 50]),
  ])
  await confirmImportUnit(page, 'batch-centimeter.stl', 'cm', { batch: true, expectedDimensions: '2 × 1 × 0.5 m' })
  await expectModelCount(page, 2)
  for (const name of ['batch-centimeter.stl', 'batch-centimeter.xyz']) {
    await expectDimensions(await selectModelDetails(page, name), '2 × 1 × 0.5 m')
  }
  await page.getByLabel('选择模型及依赖文件').setInputFiles(xyzFile('new-batch-feet.xyz', [2, 1, 0.5]))
  const dialog = page.getByRole('dialog', { name: '确认模型单位' })
  await expect(dialog.getByLabel('源单位', { exact: true })).toHaveValue('')
  await expect(dialog.getByLabel('此批次其余文件使用相同单位')).not.toBeChecked()
  await confirmImportUnit(page, 'new-batch-feet.xyz', 'ft', { expectedDimensions: '0.6096 × 0.3048 × 0.1524 m' })
  await expectModelCount(page, 3)
  await expectDimensions(await selectModelDetails(page, 'new-batch-feet.xyz'), '0.6096 × 0.3048 × 0.1524 m')
})

test('skipping an unknown-unit file continues the queue without scaling its neighbour', async ({ page }) => {
  await page.goto('./')
  await page.getByLabel('选择模型及依赖文件').setInputFiles([
    xyzFile('skip.xyz', [2000, 1000, 500]),
    stlFile('keep-meters.stl', [2, 1, 0.5]),
  ])
  const dialog = page.getByRole('dialog', { name: '确认模型单位' })
  await expect(dialog.locator('.import-unit-dialog__file')).toHaveText('skip.xyz')
  await dialog.getByRole('button', { name: '跳过此文件' }).click()
  await confirmImportUnit(page, 'keep-meters.stl', 'm', { expectedDimensions: '2 × 1 × 0.5 m' })
  await expectModelCount(page, 1)
  await expect(page.locator('.model-loading-overlay')).toHaveCount(0)
  await page.locator('.editor-toolbar button[name="toggle-queue"]').click()
  await expect(page.locator('[data-queue-item].is-succeeded')).toContainText('keep-meters.stl')
  await expect(page.locator('.scene-tree-node__source')).toHaveText('keep-meters.stl')
  await expectDimensions(await selectModelDetails(page, 'keep-meters.stl'), '2 × 1 × 0.5 m')
})

test('export and GLB reimport preserve converted dimensions and business userData exactly once', async ({ page }, testInfo) => {
  await page.goto('./')
  await page.getByLabel('选择模型及依赖文件').setInputFiles([
    stlFile('owned-mm.stl', [2000, 1000, 500]),
    { name: 'owned-mm.stl.userdata.json', mimeType: 'application/json', buffer: Buffer.from('{"assetId":"MILLIMETER-PART","units":"business-only","owner":{"name":"测绘组"}}') },
  ])
  await confirmImportUnit(page, 'owned-mm.stl', 'mm')
  await expectModelCount(page, 1)
  await expectDimensions(await selectModelDetails(page, 'owned-mm.stl'), '2 × 1 × 0.5 m')
  const downloadPromise = page.waitForEvent('download')
  await page.locator('button[name="export-selected"]').click()
  const warning = page.getByRole('dialog', { name: '导出兼容性警告' })
  if (await warning.isVisible()) await warning.getByRole('button', { name: '仍然导出' }).click()
  const downloaded = await downloadPromise
  const data = await readFile((await downloaded.path())!)
  await testInfo.attach('converted-model.glb', { body: data, contentType: 'model/gltf-binary' })
  const document = JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)).toString()) as { nodes: { extras?: Record<string, unknown> }[] }
  expect(document.nodes.find((node) => node.extras?.assetId === 'MILLIMETER-PART')?.extras)
    .toMatchObject({ units: 'business-only', owner: { name: '测绘组' } })
  await page.locator('button[name="clear-workspace"]').click()
  await expectModelCount(page, 0)
  await page.getByLabel('选择模型及依赖文件').setInputFiles({ name: 'converted.glb', mimeType: 'model/gltf-binary', buffer: data })
  await expectModelCount(page, 1)
  await expect(page.getByRole('dialog', { name: '确认模型单位' })).not.toBeVisible()
  await expectDimensions(await selectModelDetails(page, 'converted.glb'), '2 × 1 × 0.5 m')
  await page.getByLabel('搜索场景树').fill('assetId')
  await page.locator('[data-search-match="true"]').click()
  await page.locator('[data-mode="json"]').click()
  expect(JSON.parse(await page.getByTestId('json-editor').inputValue())).toMatchObject({
    assetId: 'MILLIMETER-PART', units: 'business-only', owner: { name: '测绘组' },
  })
})

test('unit preview and model details remain readable on an 800px desktop', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 800, height: 600 })
  await page.goto('./')
  await page.getByLabel('选择模型及依赖文件').setInputFiles(stlFile('small-desktop-inches.stl', [2, 1, 0.5]))
  const dialog = page.getByRole('dialog', { name: '确认模型单位' })
  await expect(dialog).toBeInViewport({ ratio: 1 })
  await dialog.getByLabel('源单位', { exact: true }).selectOption('in')
  await expect(dialog.locator('.import-unit-dialog__dimensions strong')).toHaveText('0.0508 × 0.0254 × 0.0127 m')
  await expect(dialog.getByRole('button', { name: '按此单位加载' })).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: testInfo.outputPath('unit-confirmation-800.png'), fullPage: true })
  await dialog.getByRole('button', { name: '按此单位加载' }).click()
  await expectModelCount(page, 1)
  await page.locator('button[name="show-inspector"]').click()
  // A successful import selects its root; the narrow layout has one active panel.
  await page.getByRole('button', { name: '对象详情' }).click()
  const details = page.locator('.object-details')
  await expectDimensions(details, '0.0508 × 0.0254 × 0.0127 m')
  await details.scrollIntoViewIfNeeded()
  // Scroll clipping can round a fraction of the card border; every field must fit.
  await expect(details).toBeInViewport({ ratio: 0.99 })
  for (const value of await details.locator('dd').all()) {
    await expect(value).toBeInViewport({ ratio: 1 })
  }
  expect(await details.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('unit-details-800.png'), fullPage: true })
})

test('scaling a converted mesh preserves its unit parent through undo, redo and reset', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('./')
  const source = stlFile('transform-mm.stl', [2000, 1000, 500])
  // Centre the geometry at its unchanged object origin so the real X gizmo is
  // reachable at a deterministic screen position after the normal fit action.
  source.buffer = Buffer.from(source.buffer.toString()
    .replace('vertex 0 0 0', 'vertex -1000 -500 -250')
    .replace('vertex 2000 0 0', 'vertex 1000 -500 -250')
    .replace('vertex 0 1000 500', 'vertex 0 500 250'))
  await page.getByLabel('选择模型及依赖文件').setInputFiles(source)
  await confirmImportUnit(page, source.name, 'mm')
  await expectModelCount(page, 1)
  await selectModelDetails(page, source.name)
  // The imported conversion parent is protected; select the original mesh.
  await expect(page.locator('button[name="transform-scale"]')).toBeDisabled()
  await page.locator('.scene-tree-node').filter({
    has: page.locator('.scene-tree-node__label', { hasText: /^transform-mm$/u }),
  }).click()
  await page.getByRole('button', { name: '对象详情' }).click()
  const details = page.locator('.object-details')
  const dimensions = details.locator('dt').filter({ hasText: /^实际尺寸/u }).locator('+ dd')
  await expectDimensions(details, '2 × 1 × 0.5 m')
  const scale = page.locator('button[name="transform-scale"]')
  const undo = page.locator('button[name="undo"]')
  const redo = page.locator('button[name="redo"]')
  const reset = page.locator('button[name="reset-selected-transform"]')
  await expect(reset).toBeDisabled()
  await expect(undo).toBeDisabled()
  await scale.click()
  await expect(scale).toHaveAttribute('aria-pressed', 'true')
  const canvas = page.locator('.model-viewport canvas')
  const bounds = await canvas.boundingBox()
  expect(bounds).not.toBeNull()
  const dragTarget: { handle: { x: number, y: number } | null } = { handle: null }
  // Locate the rendered red X handle, rather than clicking a fixed offset on
  // its thin axis line. CSS-sized screenshots also wait for the pending paint.
  await expect.poll(async () => {
    const screenshot = await canvas.screenshot({ scale: 'css' })
    dragTarget.handle = await page.evaluate(async (png) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(png)], { type: 'image/png' }))
      const image = new OffscreenCanvas(bitmap.width, bitmap.height)
      const context = image.getContext('2d')!
      context.drawImage(bitmap, 0, 0)
      bitmap.close()
      const pixels = context.getImageData(0, 0, image.width, image.height).data
      const columns: number[] = []
      const centerY = Math.floor(image.height / 2)
      const startX = Math.ceil(image.width / 2) + 12
      const endX = Math.min(image.width, Math.ceil(image.width / 2 + image.height / 4))
      for (let column = startX; column < endX; column += 1) {
        let redHeight = 0
        for (let row = centerY - 12; row <= centerY + 12; row += 1) {
          const offset = (row * image.width + column) * 4
          if (pixels[offset]! > 220 && pixels[offset + 1]! < 50 && pixels[offset + 2]! < 50) redHeight += 1
        }
        if (redHeight >= 8) columns.push(column)
      }
      if (columns.length < 6 || columns.length > 24
        || columns[columns.length - 1]! - columns[0]! + 1 !== columns.length) return null
      return { x: (columns[0]! + columns[columns.length - 1]!) / 2, y: centerY }
    }, [...screenshot])
    return dragTarget.handle !== null
  }, { message: 'the rendered X scale handle must be visible before dragging' }).toBe(true)
  const x = bounds!.x + dragTarget.handle!.x
  const y = bounds!.y + dragTarget.handle!.y
  await page.mouse.move(x, y)
  // Hover selects the drag plane; let its render update before pointer-down.
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
  await page.mouse.down()
  await page.mouse.move(x + 60, y, { steps: 10 })
  await page.mouse.up()
  await expect(reset).toBeEnabled()
  await expect(dimensions).not.toHaveText('2 × 1 × 0.5 m')
  const scaledDimensions = await dimensions.innerText()
  expect(scaledDimensions).toMatch(/ × 1 × 0\.5 m$/u)

  interface ExportedNode {
    mesh?: number
    children?: number[]
    scale?: number[]
    matrix?: number[]
  }
  async function expectConversionParent(): Promise<void> {
    const pending = page.waitForEvent('download')
    await page.locator('button[name="export-selected"]').click()
    const download = await pending
    const binary = await readFile((await download.path())!)
    const document = JSON.parse(binary.subarray(20, 20 + binary.readUInt32LE(12)).toString()) as { nodes: ExportedNode[] }
    const meshIndex = document.nodes.findIndex((node) => node.mesh !== undefined)
    expect(meshIndex).toBeGreaterThanOrEqual(0)
    const parent = document.nodes.find((node) => node.children?.includes(meshIndex))
    expect(parent).toBeDefined()
    const unitScale = parent!.scale ?? [parent!.matrix?.[0], parent!.matrix?.[5], parent!.matrix?.[10]]
    expect(unitScale).toHaveLength(3)
    for (const factor of unitScale) expect(factor).toBeCloseTo(0.001, 10)
    await expect(details.locator('dt', { hasText: /^导入缩放$/u }).locator('+ dd')).toHaveText('× 0.001 → 米')
  }

  await expectConversionParent()
  await undo.click()
  await expectDimensions(details, '2 × 1 × 0.5 m')
  await expect(reset).toBeDisabled()
  await expect(undo).toBeDisabled()
  await expectConversionParent()
  await redo.click()
  await expectDimensions(details, scaledDimensions)
  await expect(reset).toBeEnabled()
  await expectConversionParent()
  await reset.click()
  await expectDimensions(details, '2 × 1 × 0.5 m')
  await expect(reset).toBeDisabled()
  await expectConversionParent()
  // Reset itself is also reversible without changing the imported unit factor.
  await undo.click()
  await expectDimensions(details, scaledDimensions)
  await expectConversionParent()
  await page.screenshot({ path: testInfo.outputPath('converted-mesh-transform-history.png'), fullPage: true })
  expect(errors).toEqual([])
})
