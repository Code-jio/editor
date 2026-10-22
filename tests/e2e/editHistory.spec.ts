import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { expect, test, type Page } from '@playwright/test'

const fixture = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures/generated/triangle.glb',
)

async function loadTriangle(page: Page): Promise<void> {
  await page.goto('/')
  await page.getByLabel('选择模型及依赖文件').setInputFiles(fixture)
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型')
  await page.locator('.scene-tree-node').filter({
    has: page.locator('.scene-tree-node__label', { hasText: /^Triangle$/ }),
  }).last().click()
  await page.locator('[data-mode="json"]').click()
}

async function applyValue(page: Page, revision: number): Promise<void> {
  await page.locator('[data-testid="json-editor"]').fill(
    JSON.stringify({ historyRevision: revision, part: { id: 7 } }),
  )
  await page.locator('[data-testid="apply"]').click()
  await expect(page.locator('.action-status')).toContainText('No unapplied changes')
  await expect(page.getByTestId('apply')).toBeDisabled()
}

async function expectValue(page: Page, revision: number): Promise<void> {
  await expect(page.locator('[data-testid="json-editor"]')).toHaveValue(
    new RegExp(`"historyRevision": ${revision}`),
  )
}

async function exportSelected(page: Page): Promise<Buffer> {
  const pending = page.waitForEvent('download')
  await page.locator('button[name="export-selected"]').click()
  const download = await pending
  const target = await download.path()
  expect(target).not.toBeNull()
  return readFile(target!)
}

function triangleNode(bytes: Buffer): {
  extras?: Record<string, unknown>
  translation?: number[]
  matrix?: number[]
} {
  expect(bytes.readUInt32LE(0)).toBe(0x46546c67)
  expect(bytes.readUInt32LE(16)).toBe(0x4e4f534a)
  const json = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString()) as {
    nodes: { name?: string; extras?: Record<string, unknown>; translation?: number[]; matrix?: number[] }[]
  }
  const node = json.nodes.find((candidate) => candidate.name === 'Triangle')
  expect(node).toBeDefined()
  return node!
}

test('applied metadata history branches correctly and round-trips the exported state', async ({ page }, testInfo) => {
  const errors: Error[] = []
  page.on('pageerror', (error) => errors.push(error))
  await loadTriangle(page)
  const undo = page.locator('button[name="undo"]')
  const redo = page.locator('button[name="redo"]')
  const original = await page.locator('[data-testid="json-editor"]').inputValue()
  await expect(undo).toBeDisabled()
  await applyValue(page, 1)
  await applyValue(page, 2)
  await undo.click()
  await expectValue(page, 1)
  await undo.click()
  await expect(page.locator('[data-testid="json-editor"]')).toHaveValue(original)
  await expect(undo).toBeDisabled()
  await redo.click()
  await expectValue(page, 1)
  await redo.focus()
  await page.keyboard.press('Control+Shift+Z')
  await expectValue(page, 2)

  await exportSelected(page)
  await expect(page.locator('.scene-tree-node__dirty')).toHaveCount(0)
  await undo.focus()
  await page.keyboard.press('Control+z')
  await expectValue(page, 1)
  await expect(page.locator('.scene-tree-node__dirty').first()).toBeVisible()
  await page.keyboard.press('Control+y')
  await expectValue(page, 2)
  await expect(page.locator('.scene-tree-node__dirty')).toHaveCount(0)

  await undo.click()
  await applyValue(page, 3)
  await expect(redo).toBeDisabled()
  await expect(page.locator('.scene-tree-node__dirty').first()).toBeVisible()
  const bytes = await exportSelected(page)
  expect(triangleNode(bytes).extras).toMatchObject({ historyRevision: 3, part: { id: 7 } })
  await page.locator('button[name="clear-workspace"]').click()
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('0 个模型')
  await expect(undo).toBeDisabled()
  await expect(redo).toBeDisabled()
  await page.getByLabel('选择模型及依赖文件').setInputFiles({
    name: 'history-edited.glb', mimeType: 'model/gltf-binary', buffer: bytes,
  })
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText('1 个模型')
  await page.getByRole('textbox', { name: '搜索场景树' }).fill('historyRevision')
  await page.locator('[data-search-match="true"]').click()
  await page.locator('[data-mode="json"]').click()
  await expectValue(page, 3)
  await expect(undo).toBeDisabled()
  await page.screenshot({ path: testInfo.outputPath('history-round-trip.png'), fullPage: true })
  expect(errors).toEqual([])
})

test('native text undo stays local and an unapplied draft can cancel history replay', async ({ page }) => {
  await loadTriangle(page)
  await applyValue(page, 1)
  await applyValue(page, 2)
  const editor = page.locator('[data-testid="json-editor"]')
  await editor.press('Control+End')
  await editor.pressSequentially(' ')
  await editor.press('Control+z')
  await expectValue(page, 2)
  await expect(page.locator('button[name="redo"]')).toBeDisabled()

  await editor.fill('{"unapplied": true}')
  await page.locator('button[name="undo"]').click()
  const dialog = page.getByRole('dialog', { name: '处理未应用的 userData 修改' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(editor).toHaveValue('{"unapplied": true}')
  await page.locator('button[name="undo"]').click()
  await dialog.getByRole('button', { name: '放弃修改', exact: true }).click()
  await expectValue(page, 1)
  await page.locator('button[name="redo"]').click()
  await expectValue(page, 2)
})

test('one real gizmo drag is one history entry and reset is reversible', async ({ page }, testInfo) => {
  const errors: Error[] = []
  page.on('pageerror', (error) => errors.push(error))
  await loadTriangle(page)
  const undo = page.locator('button[name="undo"]')
  const redo = page.locator('button[name="redo"]')
  const reset = page.locator('button[name="reset-selected-transform"]')
  const box = await page.locator('section.model-viewport').boundingBox()
  expect(box).not.toBeNull()
  const x = box!.x + box!.width / 2 + 22
  const y = box!.y + box!.height / 2 - 22
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 90, y, { steps: 10 })
  await page.mouse.up()
  await expect(reset).toBeEnabled()
  const moved = triangleNode(await exportSelected(page))
  await undo.click()
  await expect(reset).toBeDisabled()
  await expect(undo).toBeDisabled()
  const restored = triangleNode(await exportSelected(page))
  expect(restored.translation ?? restored.matrix).not.toEqual(moved.translation ?? moved.matrix)
  await redo.click()
  await expect(reset).toBeEnabled()
  expect(triangleNode(await exportSelected(page))).toEqual(moved)
  await reset.click()
  await expect(reset).toBeDisabled()
  await undo.click()
  await expect(reset).toBeEnabled()
  expect(triangleNode(await exportSelected(page))).toEqual(moved)
  await page.screenshot({ path: testInfo.outputPath('transform-history.png'), fullPage: true })
  expect(errors).toEqual([])
})
