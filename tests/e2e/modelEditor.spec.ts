import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  expect,
  test,
  type FileChooser,
  type Locator,
  type Page,
} from '@playwright/test'

import { acceptFixtureUnitsAsMeters } from './helpers/importUnits'

const testDirectory = path.dirname(fileURLToPath(import.meta.url))
const fixtureRoot = path.resolve(
  testDirectory,
  '../fixtures/generated',
)

interface FixtureDropEntry {
  source: string
  virtualPath: string
  name?: string
}

interface BrowserFixturePayload {
  base64: string
  mimeType: string
  name: string
  virtualPath: string
}

interface QueueSerialObservation {
  maxLoading: number
  starts: string[]
}

function mimeType(fileName: string): string {
  const extension = path.extname(fileName).toLowerCase()
  const types: Record<string, string> = {
    '.bin': 'application/octet-stream',
    '.fbx': 'application/octet-stream',
    '.glb': 'model/gltf-binary',
    '.gltf': 'model/gltf+json',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.ktx2': 'image/ktx2',
    '.mtl': 'text/plain',
    '.obj': 'text/plain',
    '.png': 'image/png',
    '.webp': 'image/webp',
  }
  return types[extension] ?? 'application/octet-stream'
}

async function fixturePayload(
  source: string,
  name = path.basename(source),
): Promise<{
  name: string
  mimeType: string
  buffer: Buffer
}> {
  return {
    name,
    mimeType: mimeType(name),
    buffer: await readFile(path.join(fixtureRoot, source)),
  }
}

function viewport(page: Page): Locator {
  return page.locator('section.model-viewport')
}

async function visibleDropTarget(page: Page): Promise<Locator> {
  const overlay = page.locator('[data-testid="drop-overlay"]')
  return (await overlay.getAttribute('class'))?.includes(
    'model-drop-overlay--empty',
  )
    ? overlay
    : viewport(page)
}

async function dropFlatFixture(
  page: Page,
  source: string,
  name?: string,
): Promise<void> {
  await (await visibleDropTarget(page)).drop({
    files: await fixturePayload(source, name),
  })
}

async function dropVirtualFixtureTree(
  page: Page,
  entries: readonly FixtureDropEntry[],
): Promise<void> {
  const payloads: BrowserFixturePayload[] = await Promise.all(
    entries.map(async (entry) => {
      const name = entry.name ?? path.basename(entry.source)
      return {
        base64: (await readFile(path.join(fixtureRoot, entry.source)))
          .toString('base64'),
        mimeType: mimeType(name),
        name,
        virtualPath: entry.virtualPath,
      }
    }),
  )

  await viewport(page).evaluate((element, files) => {
    const transfer = new DataTransfer()

    for (const payload of files) {
      const binary = atob(payload.base64)
      const bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index)
      }
      const file = new File([bytes], payload.name, {
        type: payload.mimeType,
      })
      Object.defineProperty(file, 'webkitRelativePath', {
        configurable: true,
        value: payload.virtualPath,
      })
      transfer.items.add(file)
    }

    for (const type of ['dragenter', 'dragover', 'drop']) {
      element.dispatchEvent(
        new DragEvent(type, {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
        }),
      )
    }
  }, payloads)
}

async function dropBuffer(
  page: Page,
  name: string,
  buffer: Buffer,
): Promise<void> {
  await (await visibleDropTarget(page)).drop({
    files: {
      name,
      mimeType: mimeType(name),
      buffer,
    },
  })
}

async function expectModelCount(
  page: Page,
  count: number,
): Promise<void> {
  await expect(page.locator('.editor-toolbar__brand small')).toHaveText(
    `${count} 个模型`,
    { timeout: 20_000 },
  )
}

async function waitForQueueIdle(page: Page): Promise<void> {
  await expect(page.locator('.model-status-bar__state')).not.toContainText(
    '处理中',
    { timeout: 20_000 },
  )
}

async function openQueue(page: Page): Promise<void> {
  const button = page.locator(
    '.editor-toolbar button[name="toggle-queue"]',
  )
  if ((await button.getAttribute('aria-expanded')) !== 'true') {
    await button.click()
  }
}

async function observeSerialQueue(page: Page): Promise<void> {
  await openQueue(page)
  await page.evaluate(() => {
    const observation: QueueSerialObservation = {
      maxLoading: 0,
      starts: [],
    }
    const seen = new Set<string>()
    const sample = (): void => {
      const loadingRows = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-queue-item].is-loading',
        ),
      ]
      observation.maxLoading = Math.max(
        observation.maxLoading,
        loadingRows.length,
      )

      for (const row of loadingRows) {
        const name = row.querySelector(
          '.model-load-queue__identity strong',
        )?.textContent?.trim()
        if (name !== undefined && name.length > 0 && !seen.has(name)) {
          seen.add(name)
          observation.starts.push(name)
        }
      }
    }
    const observer = new MutationObserver(sample)
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ['class'],
      childList: true,
      subtree: true,
    })
    sample()
    Reflect.set(globalThis, '__queueSerialObservation', {
      observation,
      observer,
    })
  })
}

async function readSerialQueueObservation(
  page: Page,
): Promise<QueueSerialObservation> {
  return page.evaluate(() => {
    const record = Reflect.get(globalThis, '__queueSerialObservation') as {
      observation: QueueSerialObservation
      observer: MutationObserver
    }
    record.observer.disconnect()
    return structuredClone(record.observation)
  })
}

async function slowBrowserFileReads(page: Page): Promise<void> {
  await page.evaluate(() => {
    const originalArrayBuffer = Blob.prototype.arrayBuffer
    Object.defineProperty(Blob.prototype, 'arrayBuffer', {
      configurable: true,
      value: async function delayedArrayBuffer(
        this: Blob,
      ): Promise<ArrayBuffer> {
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 40)
        })
        return Reflect.apply(originalArrayBuffer, this, [])
      },
    })
  })
}

async function clearWorkspace(page: Page): Promise<void> {
  const clear = page.locator(
    '.editor-toolbar button[name="clear-workspace"]',
  )
  if (await clear.isEnabled()) {
    await clear.click()
  }
}

async function addFormField(
  page: Page,
  key: string,
  value: string,
): Promise<void> {
  await page.getByRole('button', { name: '添加属性' }).click()
  const row = page.locator('[data-testid="field-row"]').last()
  await row.locator('[data-testid="field-key"]').fill(key)
  await row.locator('[data-testid="scalar-string"]').fill(value)
}

async function applyDraft(page: Page): Promise<void> {
  const apply = page.locator('[data-testid="apply"]')
  await expect(apply).toBeEnabled()
  await apply.click()
  await expect(page.locator('.action-status')).toHaveCount(0)
  await expect(apply).toBeDisabled()
}

async function editJson(
  page: Page,
  value: Record<string, unknown>,
): Promise<void> {
  await page.locator('[data-mode="json"]').click()
  const editor = page.locator('[data-testid="json-editor"]')
  await editor.fill(JSON.stringify(value, null, 2))
  await applyDraft(page)
}

function observeRuntime(page: Page): {
  pageErrors: Error[]
  externalRequests: string[]
} {
  const pageErrors: Error[] = []
  const externalRequests: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error))
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (
      (url.protocol === 'http:' || url.protocol === 'https:')
      && url.origin !== 'http://127.0.0.1:4173'
    ) {
      externalRequests.push(request.url())
    }
  })
  return { pageErrors, externalRequests }
}

test.beforeEach(async ({ page }) => {
  await acceptFixtureUnitsAsMeters(page)
  await page.goto('/')
  await expect(page.getByRole('heading', {
    name: 'Model Metadata Workbench',
  })).toBeAttached()
})

test('1-6: loads four formats serially, isolates failure, retries at tail, appends, and exposes hierarchy', async ({ page }) => {
  const runtime = observeRuntime(page)

  await test.step('1-3: one virtual-path batch contains four formats and a corrupt item without stopping later models', async () => {
    await slowBrowserFileReads(page)
    await observeSerialQueue(page)
    await dropVirtualFixtureTree(page, [
      { source: 'triangle.glb', virtualPath: 'batch/triangle.glb' },
      { source: 'broken.glb', virtualPath: 'batch/broken.glb' },
      { source: 'gltf/model.gltf', virtualPath: 'batch/gltf/model.gltf' },
      { source: 'gltf/mesh.bin', virtualPath: 'batch/gltf/mesh.bin' },
      {
        source: 'gltf/textures/checker.png',
        virtualPath: 'batch/gltf/textures/checker.png',
      },
      { source: 'fbx/model.fbx', virtualPath: 'batch/fbx/model.fbx' },
      {
        source: 'fbx/textures/checker.png',
        virtualPath: 'batch/fbx/textures/checker.png',
      },
      { source: 'obj/model.obj', virtualPath: 'batch/obj/model.obj' },
      {
        source: 'obj/materials/model.mtl',
        virtualPath: 'batch/obj/materials/model.mtl',
      },
      {
        source: 'obj/textures/checker.png',
        virtualPath: 'batch/obj/textures/checker.png',
      },
    ])

    await expectModelCount(page, 4)
    await waitForQueueIdle(page)

    const rows = page.locator('[data-queue-item]')
    await expect(rows).toHaveCount(5)
    await expect(rows.nth(0)).toContainText('triangle.glb')
    await expect(rows.nth(1)).toContainText('broken.glb')
    await expect(rows.nth(2)).toContainText('model.gltf')
    await expect(rows.nth(3)).toContainText('model.fbx')
    await expect(rows.nth(4)).toContainText('model.obj')
    await expect(rows.filter({ hasText: 'broken.glb' })).toContainText('失败')
    await expect(rows.filter({ hasText: 'model.obj' })).toContainText('已加载')

    expect(await readSerialQueueObservation(page)).toEqual({
      maxLoading: 1,
      starts: [
        'triangle.glb',
        'broken.glb',
        'model.gltf',
        'model.fbx',
        'model.obj',
      ],
    })
  })

  await test.step('4: retry receives a new tail order and can be removed after another isolated failure', async () => {
    const broken = page.locator('[data-queue-item]').filter({
      hasText: 'broken.glb',
    })
    await broken.getByRole('button', { name: '重试' }).press('Enter')
    await waitForQueueIdle(page)
    const rows = page.locator('[data-queue-item]')
    await expect(rows.last()).toContainText('broken.glb')
    await expect(rows.last()).toContainText('失败')
    await rows.last().getByRole('button', { name: '移除' }).press('Enter')
    await expect(page.locator('[data-queue-item]')).toHaveCount(4)
    await expectModelCount(page, 4)
  })

  await test.step('5-6: a later flat batch appends without data loss and every model remains an independent tree root', async () => {
    await dropFlatFixture(page, 'triangle.glb', 'later.glb')
    await expectModelCount(page, 5)
    await waitForQueueIdle(page)

    const sources = page.locator('.scene-tree-node__source')
    await expect(sources).toHaveCount(5)
    await expect(sources).toContainText([
      'triangle.glb',
      'model.gltf',
      'model.fbx',
      'model.obj',
      'later.glb',
    ])
    await expect(page.locator('.scene-tree-node--root .scene-tree-node__label')).toHaveText('场景')
    await expect(page.locator('.scene-tree-node__metadata').first())
      .toContainText('userData')
  })

  expect(runtime.pageErrors).toEqual([])
  expect(runtime.externalRequests).toEqual([])
})

test('7-8 and invalid-input isolation: synchronizes tree/viewport selection and edits roots and children in both modes', async ({ page }) => {
  await dropVirtualFixtureTree(page, [
    { source: 'gltf/model.gltf', virtualPath: 'gltf/model.gltf' },
    { source: 'gltf/mesh.bin', virtualPath: 'gltf/mesh.bin' },
    {
      source: 'gltf/textures/checker.png',
      virtualPath: 'gltf/textures/checker.png',
    },
  ])
  await expectModelCount(page, 1)

  await test.step('8: edit the model root in Form mode', async () => {
    await addFormField(page, 'rootOwner', 'browser-e2e')
    await applyDraft(page)
    await expect(page.locator('.scene-tree-node__metadata').first())
      .not.toContainText('userData 0')
  })

  const triangleNode = page.locator('.scene-tree-node').filter({
    has: page.locator('.scene-tree-node__label', {
      hasText: /^Triangle$/,
    }),
  }).last()

  await test.step('7: tree selection updates Inspector and viewport picking returns to the mesh', async () => {
    await triangleNode.click()
    await expect(page.locator('.selection-summary strong')).toHaveText(
      'Triangle',
    )

    const rootNode = page.locator('.scene-tree-node').filter({
      has: page.locator('.scene-tree-node__source', {
        hasText: 'model.gltf',
      }),
    })
    await rootNode.click()
    await expect(page.locator('.selection-summary strong')).not.toHaveText(
      'Triangle',
    )

    const box = await viewport(page).boundingBox()
    expect(box).not.toBeNull()
    await page.mouse.click(
      box!.x + box!.width / 2,
      box!.y + box!.height / 2,
    )
    await expect(page.locator('.selection-summary strong')).toHaveText(
      'Triangle',
    )
  })

  await test.step('8 and 13: JSON edits preserve nested data, invalid source blocks selection, and Cancel restores safety', async () => {
    await editJson(page, {
      childFlag: true,
      nested: { value: 7 },
    })

    const editor = page.locator('[data-testid="json-editor"]')
    await editor.fill('{"childFlag":')
    await expect(page.getByRole('alert')).toContainText('JSON 格式无效')

    const rootNode = page.locator('.scene-tree-node').filter({
      has: page.locator('.scene-tree-node__source', {
        hasText: 'model.gltf',
      }),
    })
    await rootNode.click()
    await expect(page.locator('.selection-summary strong')).toHaveText(
      'Triangle',
    )

    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.locator('.selection-summary strong')).toHaveText(
      'Triangle',
    )

    await page.locator('[data-testid="cancel"]').click()
    await rootNode.click()
    await expect(page.locator('.selection-summary strong')).not.toHaveText(
      'Triangle',
    )
    await triangleNode.click()
    await page.locator('[data-mode="json"]').click()
    await expect(page.locator('[data-testid="json-editor"]')).toHaveValue(
      /"childFlag": true/u,
    )
  })
})

test('9: selected-model GLB download reloads one model with root and child userData', async ({ page }) => {
  await dropVirtualFixtureTree(page, [
    { source: 'gltf/model.gltf', virtualPath: 'gltf/model.gltf' },
    { source: 'gltf/mesh.bin', virtualPath: 'gltf/mesh.bin' },
    {
      source: 'gltf/textures/checker.png',
      virtualPath: 'gltf/textures/checker.png',
    },
  ])
  await expectModelCount(page, 1)
  await addFormField(page, 'rootRoundTrip', 'selected')
  await applyDraft(page)

  const triangleNode = page.locator('.scene-tree-node').filter({
    has: page.locator('.scene-tree-node__label', {
      hasText: /^Triangle$/,
    }),
  }).last()
  await triangleNode.click()
  await editJson(page, {
    childRoundTrip: 'selected-child',
  })

  await dropFlatFixture(page, 'triangle.glb', 'other.glb')
  await expectModelCount(page, 2)
  await page.locator('.scene-tree-node').filter({
    has: page.locator('.scene-tree-node__source', {
      hasText: 'model.gltf',
    }),
  }).click()

  const downloadPromise = page.waitForEvent('download')
  await page.locator(
    '.editor-toolbar button[name="export-selected"]',
  ).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('model-edited.glb')
  const downloadedPath = await download.path()
  expect(downloadedPath).not.toBeNull()
  const bytes = await readFile(downloadedPath!)

  await clearWorkspace(page)
  const dirtyDialog = page.getByRole('dialog', {
    name: '放弃未导出的修改',
  })
  if (await dirtyDialog.isVisible()) {
    await dirtyDialog.getByRole('button', {
      name: '放弃并继续',
    }).click()
  }
  await expectModelCount(page, 0)

  await dropBuffer(page, download.suggestedFilename(), bytes)
  await expectModelCount(page, 1)
  await expect(page.locator('.scene-tree-node__source')).toHaveCount(1)

  const search = page.getByRole('textbox', { name: '搜索场景树' })
  await search.fill('rootRoundTrip')
  await page.locator('[data-search-match="true"]').click()
  await page.locator('[data-mode="json"]').click()
  await expect(page.locator('[data-testid="json-editor"]')).toHaveValue(
    /"rootRoundTrip": "selected"/u,
  )

  await search.fill('childRoundTrip')
  await page.locator('[data-search-match="true"]').click()
  await page.locator('[data-mode="json"]').click()
  await expect(page.locator('[data-testid="json-editor"]')).toHaveValue(
    /"childRoundTrip": "selected-child"/u,
  )
})

test('10-11: all-model export preserves ordered roots and dirty remove/clear actions require confirmation', async ({ page }) => {
  await dropFlatFixture(page, 'triangle.glb', 'first.glb')
  await expectModelCount(page, 1)
  await editJson(page, { exportedOrder: 'first' })

  await test.step('11: a dirty selected model is not removed without explicit destructive confirmation', async () => {
    const removeButton = page.locator(
      '.editor-toolbar button[name="remove-selected-model"]',
    )
    await removeButton.click()
    const dialog = page.getByRole('dialog', {
      name: '放弃未导出的修改',
    })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: '保留并取消' }).click()
    await expect(dialog).not.toBeVisible()
    await expect(removeButton).toBeFocused()
    await expectModelCount(page, 1)
  })

  await dropFlatFixture(page, 'triangle.glb', 'second.glb')
  await expectModelCount(page, 2)
  const secondRoot = page.locator('.scene-tree-node').filter({
    has: page.locator('.scene-tree-node__source', {
      hasText: 'second.glb',
    }),
  })
  await secondRoot.click()
  await editJson(page, { exportedOrder: 'second' })

  const downloadPromise = page.waitForEvent('download')
  await page.locator('.editor-toolbar button[name="export-all"]').click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('models-edited.glb')
  const downloadedPath = await download.path()
  expect(downloadedPath).not.toBeNull()
  const bytes = await readFile(downloadedPath!)

  await test.step('11: dirty workspace clear supports both keep and destructive confirmation branches', async () => {
    await editJson(page, {
      exportedOrder: 'second',
      changedAfterExport: true,
    })
    const clearButton = page.locator(
      '.editor-toolbar button[name="clear-workspace"]',
    )
    const dialog = page.getByRole('dialog', {
      name: '放弃未导出的修改',
    })

    await clearButton.click()
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: '保留并取消' }).click()
    await expect(dialog).not.toBeVisible()
    await expect(clearButton).toBeFocused()
    await expectModelCount(page, 2)

    await clearButton.press('Enter')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: '放弃并继续' }).click()
  })
  await expectModelCount(page, 0)
  await dropBuffer(page, download.suggestedFilename(), bytes)
  await expectModelCount(page, 1)

  const search = page.getByRole('textbox', { name: '搜索场景树' })
  await search.fill('exportedOrder')
  const matches = page.locator('[data-search-match="true"]')
  await expect(matches).toHaveCount(2)
  const exportedOrder: string[] = []
  for (let index = 0; index < 2; index += 1) {
    await matches.nth(index).click()
    await page.locator('[data-mode="json"]').click()
    exportedOrder.push(
      await page.locator('[data-testid="json-editor"]').inputValue(),
    )
  }
  expect(exportedOrder[0]).toContain('"exportedOrder": "first"')
  expect(exportedOrder[1]).toContain('"exportedOrder": "second"')
})

test('12-14: active clear prevents stale resurrection, dependency failures stay isolated, and desktop breakpoints remain keyboard-safe', async ({ page }) => {
  await test.step('12: clear an active textured load and ensure late completion cannot resurrect it', async () => {
    await page.addInitScript(() => {
      const original = globalThis.createImageBitmap
      if (typeof original !== 'function') {
        return
      }
      let release: (() => void) | undefined
      Object.defineProperty(globalThis, '__releaseImageBitmapForTest', {
        configurable: true,
        value: () => {
          release?.()
          Reflect.set(globalThis, 'createImageBitmap', original)
        },
      })
      const delayedCreateImageBitmap = async (
        ...args: unknown[]
      ): Promise<ImageBitmap> => {
        await new Promise<void>((resolve) => {
          release = resolve
        })
        return Reflect.apply(
          original,
          globalThis,
          args,
        ) as Promise<ImageBitmap>
      }
      Reflect.set(
        globalThis,
        'createImageBitmap',
        delayedCreateImageBitmap,
      )
    })
    await page.reload()
    await dropFlatFixture(page, 'triangle.glb', 'slow.glb')
    await expect(page.locator('.model-status-bar__state')).toContainText(
      '处理中',
    )
    await clearWorkspace(page)
    await page.evaluate(() => {
      const release = Reflect.get(
        globalThis,
        '__releaseImageBitmapForTest',
      )
      if (typeof release === 'function') {
        Reflect.apply(release, undefined, [])
      }
    })
    await waitForQueueIdle(page)
    await expectModelCount(page, 0)
  })

  await test.step('13: missing and ambiguous dependencies fail without damaging an already loaded model', async () => {
    await dropFlatFixture(page, 'triangle.glb', 'safe.glb')
    await expectModelCount(page, 1)

    await dropFlatFixture(
      page,
      'missing-dependency/model.gltf',
      'missing.gltf',
    )
    await waitForQueueIdle(page)
    await expectModelCount(page, 1)

    await dropVirtualFixtureTree(page, [
      {
        source: 'ambiguous-dependency/model.gltf',
        virtualPath: 'ambiguous/model.gltf',
      },
      {
        source: 'ambiguous-dependency/a/mesh.bin',
        virtualPath: 'ambiguous/a/mesh.bin',
      },
      {
        source: 'ambiguous-dependency/b/mesh.bin',
        virtualPath: 'ambiguous/b/mesh.bin',
      },
    ])
    await waitForQueueIdle(page)
    await expectModelCount(page, 1)
    await openQueue(page)
    await expect(page.locator('[data-queue-item]').filter({
      hasText: 'missing.gltf',
    })).toContainText('失败')
    await expect(page.locator('[data-queue-item]').filter({
      hasText: 'model.gltf',
    }).last()).toContainText('失败')
  })

  await test.step('14: desktop, compact, minimum width, and separator keyboard behavior are explicit', async () => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const separators = page.getByRole('separator')
    await expect(separators).toHaveCount(2)
    const before = Number(await separators.first().getAttribute(
      'aria-valuenow',
    ))
    await separators.first().press('ArrowRight')
    await expect(separators.first()).toHaveAttribute(
      'aria-valuenow',
      String(before + 10),
    )

    await page.setViewportSize({ width: 1023, height: 768 })
    const sidebarSwitcher = page.getByRole('group', {
      name: '侧栏面板',
    })
    await expect(sidebarSwitcher).toBeVisible()
    await expect(page.getByRole('complementary', {
      name: '场景树面板',
    })).toBeVisible()

    const inspectorSwitch = sidebarSwitcher.getByRole('button', {
      name: 'userData',
    })
    await inspectorSwitch.press('Enter')
    await expect(page.getByRole('complementary', {
      name: 'userData 检查器',
    })).toBeVisible()
    const formTab = page.getByRole('tab', { name: '表单' })
    await formTab.focus()
    await formTab.press('End')
    await expect(page.getByRole('tab', { name: 'JSON' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(page.getByRole('tab', { name: 'JSON' })).toBeFocused()

    await sidebarSwitcher.getByRole('button', {
      name: '场景树',
    }).press('Enter')
    await expect(page.getByRole('complementary', {
      name: '场景树面板',
    })).toBeVisible()

    await page.setViewportSize({ width: 799, height: 768 })
    await expect(page.getByRole('alert')).toContainText(
      '需要更宽的桌面窗口',
    )
    await expect(page.locator('.editor-shell__workbench')).toHaveCount(0)
  })
})

test('15: transforms and resets one selected mesh through the real viewport gizmo', async ({
  page,
}, testInfo) => {
  const runtime = observeRuntime(page)
  await dropFlatFixture(page, 'triangle.glb')
  await expectModelCount(page, 1)
  await waitForQueueIdle(page)

  const triangleNode = page.locator('.scene-tree-node').filter({
    has: page.locator('.scene-tree-node__label', {
      hasText: /^Triangle$/,
    }),
  }).last()
  await triangleNode.click()
  await expect(page.locator('.selection-summary strong')).toHaveText(
    'Triangle',
  )

  const translate = page.locator(
    'button[name="transform-translate"]',
  )
  const rotate = page.locator('button[name="transform-rotate"]')
  const scale = page.locator('button[name="transform-scale"]')
  const reset = page.locator(
    'button[name="reset-selected-transform"]',
  )
  await expect(translate).toBeEnabled()
  await expect(translate).toHaveAttribute('aria-pressed', 'true')
  await expect(rotate).toBeEnabled()
  await expect(scale).toBeEnabled()
  await expect(reset).toBeDisabled()

  await page.screenshot({
    path: testInfo.outputPath('selected-mesh-transform-controls.png'),
    fullPage: true,
  })

  const box = await viewport(page).boundingBox()
  expect(box).not.toBeNull()
  const gizmoX = box!.x + box!.width / 2 + 22
  const gizmoY = box!.y + box!.height / 2 - 22
  await page.mouse.move(gizmoX, gizmoY)
  await page.mouse.down()
  await page.mouse.move(gizmoX + 90, gizmoY, { steps: 10 })
  await page.mouse.up()

  await expect(reset).toBeEnabled()
  await reset.click()
  await expect(reset).toBeDisabled()

  await rotate.click()
  await expect(rotate).toHaveAttribute('aria-pressed', 'true')
  await expect(translate).toHaveAttribute('aria-pressed', 'false')
  expect(runtime.pageErrors).toEqual([])
  expect(runtime.externalRequests).toEqual([])
})

test('16: supplements a failed task through the file picker and round-trips edited extras', async ({ page }, testInfo) => {
  const runtime = observeRuntime(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await dropFlatFixture(page, 'triangle.glb', 'safe.glb')
  await expectModelCount(page, 1)
  await dropFlatFixture(page, 'gltf/model.gltf', 'recover.gltf')
  await waitForQueueIdle(page)
  await openQueue(page)
  const task = page.locator('[data-queue-item]').filter({ hasText: 'recover.gltf' })
  await expect(task).toContainText('当前发现缺少本地依赖文件')
  await expect(task).toContainText('mesh.bin')
  await page.screenshot({ path: testInfo.outputPath('recovery-needs-files.png'), fullPage: true })

  const chooseDependencies = async (files: Parameters<FileChooser['setFiles']>[0]) => {
    const chooserPromise = page.waitForEvent('filechooser')
    await task.getByRole('button', { name: '补齐依赖并重试' }).click()
    await (await chooserPromise).setFiles(files)
  }

  // An empty selection behaves like cancellation; a wrong file can be followed
  // by another supplement without resubmitting the main model.
  const initialAttempt = await task.locator('.model-load-queue__identity small').textContent()
  await chooseDependencies([])
  await expect(task.locator('.model-load-queue__identity small')).toHaveText(initialAttempt!)
  const wrong = { name: 'unrelated.txt', mimeType: 'text/plain', buffer: Buffer.from('unrelated') }
  await chooseDependencies([wrong])
  await expect(task).toHaveClass(/is-failed/u)
  await expect(task).toContainText('mesh.bin')
  const failedAttempt = await task.locator('.model-load-queue__identity small').textContent()
  await chooseDependencies([wrong])
  await expect(page.getByRole('alert')).toContainText('已存在')
  await expect(task.locator('.model-load-queue__identity small')).toHaveText(failedAttempt!)
  await expectModelCount(page, 1)

  await chooseDependencies([
    await fixturePayload('gltf/mesh.bin'),
    await fixturePayload('gltf/textures/checker.png'),
  ])
  await expect(task).toHaveClass(/is-succeeded/u)
  await expectModelCount(page, 2)
  await expect(page.locator('[data-queue-item]')).toHaveCount(2)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.locator('.scene-tree-node').filter({
    has: page.locator('.scene-tree-node__label', { hasText: /^Triangle$/u }),
  }).last().click()
  await editJson(page, { recoveredFromMissingFiles: true, part: { id: 7 } })
  await page.screenshot({ path: testInfo.outputPath('recovery-edited.png'), fullPage: true })

  const downloadPromise = page.waitForEvent('download')
  await page.locator('.editor-toolbar button[name="export-selected"]').click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('recover-edited.glb')
  const bytes = await readFile((await download.path())!)
  await clearWorkspace(page)
  await expectModelCount(page, 0)
  await dropBuffer(page, download.suggestedFilename(), bytes)
  await expectModelCount(page, 1)
  await page.getByRole('textbox', { name: '搜索场景树' }).fill('recoveredFromMissingFiles')
  await page.locator('[data-search-match="true"]').click()
  await page.locator('[data-mode="json"]').click()
  await expect(page.locator('[data-testid="json-editor"]')).toHaveValue(/"recoveredFromMissingFiles": true/u)
  await expect(page.locator('[data-testid="json-editor"]')).toHaveValue(/"id": 7/u)
  await page.screenshot({ path: testInfo.outputPath('recovery-round-trip.png'), fullPage: true })
  expect(runtime.pageErrors).toEqual([])
  expect(runtime.externalRequests).toEqual([])
})

test('17: clearing an active supplemented load prevents resurrection and releases dependency URLs', async ({ page }) => {
  const runtime = observeRuntime(page)
  await dropFlatFixture(page, 'missing-dependency/model.gltf', 'cancel-recovery.gltf')
  await waitForQueueIdle(page)
  await openQueue(page)
  const task = page.locator('[data-queue-item]').filter({ hasText: 'cancel-recovery.gltf' })
  await expect(task).toContainText('missing/mesh.bin')
  await page.evaluate(() => {
    const createUrl = URL.createObjectURL
    const revokeUrl = URL.revokeObjectURL
    const state = { started: false, created: [] as string[], revoked: [] as string[], release: () => {} }
    const gate = new Promise<void>((resolve) => { state.release = resolve })
    // The loader fetches the supplemented buffer via Blob URL. Hold that read
    // after URL creation so clearing races with real dependency activity.
    const originalFetch = window.fetch
    window.fetch = async (...args) => {
      const request = args[0]
      const url = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url
      if (url.startsWith('blob:')) {
        state.started = true
        await gate
      }
      return originalFetch(...args)
    }
    URL.createObjectURL = (blob) => {
      const url = createUrl.call(URL, blob)
      state.created.push(url)
      return url
    }
    URL.revokeObjectURL = (url) => {
      state.revoked.push(url)
      revokeUrl.call(URL, url)
    }
    Reflect.set(window, '__recoveryLoad', state)
  })
  const chooserPromise = page.waitForEvent('filechooser')
  await task.getByRole('button', { name: '补齐依赖并重试' }).click()
  await (await chooserPromise).setFiles(await fixturePayload('gltf/mesh.bin'))
  await expect.poll(() => page.evaluate(() => Reflect.get(window, '__recoveryLoad').started)).toBe(true)
  await clearWorkspace(page)
  await page.evaluate(() => Reflect.get(window, '__recoveryLoad').release())
  await waitForQueueIdle(page)
  await expectModelCount(page, 0)
  const urls = await page.evaluate(() => {
    const state = Reflect.get(window, '__recoveryLoad') as { created: string[], revoked: string[] }
    return { created: state.created, revoked: state.revoked }
  })
  expect(urls.created).toHaveLength(1)
  expect(urls.revoked).toEqual(urls.created)
  expect(runtime.pageErrors).toEqual([])
  expect(runtime.externalRequests).toEqual([])
})
