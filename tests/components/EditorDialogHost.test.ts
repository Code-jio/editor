import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

import EditorDialogHost, {
  createEditorDialogController,
} from '@/components/editor/EditorDialogHost.vue'
import type {
  ModelId,
  ObjectUuid,
} from '@/types/editor'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('EditorDialogHost', () => {
  const unitRequest = {
    fileName: 'housing.stl',
    format: 'stl',
    dimensions: [2000, 1000, 500],
    batchId: 'batch-units',
  } as const

  it('requires an explicit source unit and previews the resulting dimensions in meters', async () => {
    const controller = createEditorDialogController()
    const wrapper = mount(EditorDialogHost, {
      attachTo: document.body,
      props: { controller },
    })
    const result = controller.resolveImportUnit(unitRequest)
    await nextTick()

    const dialog = document.body.querySelector('.import-unit-dialog')!
    const select = dialog.querySelector('select')!
    const confirm = Array.from(document.body.querySelectorAll<HTMLButtonElement>(
      '.editor-confirmation-dialog__actions button',
    )).find((button) => button.textContent?.includes('按此单位加载'))!
    expect(dialog.textContent).toContain('housing.stl')
    expect(select.value).toBe('')
    expect(confirm.disabled).toBe(true)
    expect(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false)

    select.value = 'mm'
    select.dispatchEvent(new Event('change'))
    await nextTick()
    expect(dialog.textContent).toContain('2 × 1 × 0.5 m')
    expect(confirm.disabled).toBe(false)

    select.value = 'in'
    select.dispatchEvent(new Event('change'))
    await nextTick()
    expect(dialog.textContent).toContain('50.8 × 25.4 × 12.7 m')
    confirm.click()
    await expect(result).resolves.toBe('in')
    wrapper.unmount()
    controller.dispose()
  })

  it('serializes unit prompts with draft prompts and cancels units safely', async () => {
    const controller = createEditorDialogController()
    const draft = controller.gateway.resolveDraft({
      currentUuid: 'object-a' as ObjectUuid,
      currentModelId: 'model-a' as ModelId,
      reason: { kind: 'clear-workspace' },
    })
    const unit = controller.resolveImportUnit(unitRequest)
    expect(controller.current.value?.kind).toBe('draft')
    controller.settle('discard')
    await expect(draft).resolves.toBe('discard')
    await nextTick()
    expect(controller.current.value?.kind).toBe('import-unit')
    controller.cancelCurrent()
    await expect(unit).resolves.toBeNull()
    controller.dispose()
  })

  it('remembers a batch only after opt-in, also resolves queued batch prompts, and forgets on reset', async () => {
    const controller = createEditorDialogController()
    const first = controller.resolveImportUnit(unitRequest)
    controller.settleImportUnit('mm')
    await expect(first).resolves.toBe('mm')
    const second = controller.resolveImportUnit({ ...unitRequest, fileName: 'second.stl' })
    expect(controller.current.value?.kind).toBe('import-unit')
    const queued = controller.resolveImportUnit({ ...unitRequest, fileName: 'third.stl' })
    controller.settleImportUnit('cm', true)
    await expect(second).resolves.toBe('cm')
    await expect(queued).resolves.toBe('cm')
    await expect(controller.resolveImportUnit(unitRequest)).resolves.toBe('cm')
    expect(controller.current.value).toBeNull()

    const otherBatch = controller.resolveImportUnit({ ...unitRequest, batchId: 'different-batch' })
    expect(controller.current.value?.kind).toBe('import-unit')
    controller.cancelCurrent()
    await expect(otherBatch).resolves.toBeNull()
    controller.resetImportUnits()
    const afterReset = controller.resolveImportUnit(unitRequest)
    expect(controller.current.value?.kind).toBe('import-unit')
    controller.cancelCurrent()
    await expect(afterReset).resolves.toBeNull()
    controller.dispose()
  })

  it('aborts only the requested active unit prompt, removes its listener, and advances the queue', async () => {
    const trigger = document.createElement('button')
    document.body.append(trigger)
    trigger.focus()
    const controller = createEditorDialogController()
    const abort = new AbortController()
    const removeListener = vi.spyOn(abort.signal, 'removeEventListener')
    const unit = controller.resolveImportUnit(unitRequest, abort.signal)
    const warning = controller.gateway.confirmExportWarnings([])
    abort.abort()
    await expect(unit).resolves.toBeNull()
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function))
    await nextTick()
    expect(controller.current.value?.kind).toBe('warnings')
    controller.settle(true)
    await expect(warning).resolves.toBe(true)
    controller.restoreFocus()
    expect(document.activeElement).toBe(trigger)
    controller.dispose()
  })

  it('removes aborted pending unit requests without cancelling the active draft or a later request', async () => {
    const controller = createEditorDialogController()
    const draft = controller.gateway.confirmDiscardDirtyModels([])
    const abort = new AbortController()
    const unit = controller.resolveImportUnit(unitRequest, abort.signal)
    const other = controller.resolveImportUnit({ ...unitRequest, fileName: 'other.stl' })
    abort.abort()
    await expect(unit).resolves.toBeNull()
    expect(controller.current.value?.kind).toBe('dirty')
    controller.settle(true)
    await expect(draft).resolves.toBe(true)
    await nextTick()
    expect(controller.current.value).toMatchObject({
      kind: 'import-unit', context: { fileName: 'other.stl' },
    })
    controller.settleImportUnit('m')
    await expect(other).resolves.toBe('m')
    controller.dispose()
  })

  it('cancels all unit prompts on reset while retaining unrelated confirmations', async () => {
    const controller = createEditorDialogController()
    const first = controller.resolveImportUnit(unitRequest)
    const warning = controller.gateway.confirmExportWarnings([])
    const second = controller.resolveImportUnit(unitRequest)
    controller.resetImportUnits()
    await expect(first).resolves.toBeNull()
    await expect(second).resolves.toBeNull()
    await nextTick()
    expect(controller.current.value?.kind).toBe('warnings')
    controller.settle(true)
    await expect(warning).resolves.toBe(true)
    controller.dispose()
  })

  it('settles unit requests on disposal and refuses already aborted or disposed requests', async () => {
    const controller = createEditorDialogController()
    const aborted = new AbortController()
    aborted.abort()
    await expect(controller.resolveImportUnit(unitRequest, aborted.signal)).resolves.toBeNull()
    expect(controller.current.value).toBeNull()

    const abort = new AbortController()
    const removeListener = vi.spyOn(abort.signal, 'removeEventListener')
    const active = controller.resolveImportUnit(unitRequest, abort.signal)
    const pending = controller.resolveImportUnit(unitRequest)
    controller.dispose()
    await expect(active).resolves.toBeNull()
    await expect(pending).resolves.toBeNull()
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function))
    await expect(controller.resolveImportUnit(unitRequest)).resolves.toBeNull()
    expect(controller.current.value).toBeNull()
  })

  it('provides the explicit three-way draft decision and restores trigger focus', async () => {
    const trigger = document.createElement('button')
    document.body.append(trigger)
    trigger.focus()
    const controller = createEditorDialogController()
    const wrapper = mount(EditorDialogHost, {
      attachTo: document.body,
      props: { controller },
    })

    const result = controller.gateway.resolveDraft({
      currentUuid: 'object-a' as ObjectUuid,
      currentModelId: 'model-a' as ModelId,
      reason: {
        kind: 'selection',
        targetUuid: 'object-b' as ObjectUuid,
      },
    })
    await nextTick()

    const draftDialog = document.body.querySelector(
      '[aria-label="处理未应用的 userData 修改"]',
    )
    expect(draftDialog).not.toBeNull()
    expect(
      document.body.querySelectorAll(
        '.editor-confirmation-dialog__actions button',
      ),
    ).toHaveLength(3)

    const discard = Array.from(
      draftDialog!.querySelectorAll('button'),
    ).find((button) => button.textContent?.includes('放弃修改'))
    discard?.click()
    await flushPromises()

    await expect(result).resolves.toBe('discard')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(trigger)
    })
    wrapper.unmount()
    controller.dispose()
  })

  it('restores the last external focus when an operation disables its trigger before prompting', async () => {
    const trigger = document.createElement('button')
    document.body.append(trigger)
    const controller = createEditorDialogController()
    const wrapper = mount(EditorDialogHost, {
      attachTo: document.body,
      props: { controller },
    })

    trigger.focus()
    trigger.disabled = true
    const result = controller.gateway.confirmDiscardDirtyModels([
      'model-a' as ModelId,
    ])
    await nextTick()
    controller.settle(false)
    trigger.disabled = false
    await expect(result).resolves.toBe(false)
    controller.restoreFocus()

    expect(document.activeElement).toBe(trigger)
    wrapper.unmount()
    controller.dispose()
  })

  it('maps close and escape semantics to safe cancellation and queues prompts', async () => {
    const controller = createEditorDialogController()
    const wrapper = mount(EditorDialogHost, {
      attachTo: document.body,
      props: { controller },
    })
    const dirtyResult = controller.gateway.confirmDiscardDirtyModels([
      'model-a' as ModelId,
    ])
    const warningResult = controller.gateway.confirmExportWarnings([
      { code: 'shader-material', message: '材质无法完整导出' },
    ])
    await nextTick()

    expect(document.body.textContent).toContain('放弃未导出的修改')
    const closeButton = document.body.querySelector<HTMLButtonElement>(
      '.editor-confirmation-dialog .el-dialog__headerbtn',
    )
    expect(closeButton).not.toBeNull()
    closeButton?.click()
    await flushPromises()
    await expect(dirtyResult).resolves.toBe(false)

    expect(document.body.textContent).toContain('导出兼容性警告')
    controller.cancelCurrent()
    await flushPromises()
    await expect(warningResult).resolves.toBe(false)
    wrapper.unmount()
    controller.dispose()
  })

  it('handles affirmative dirty/warning choices and every draft reason', async () => {
    const controller = createEditorDialogController()
    const wrapper = mount(EditorDialogHost, {
      attachTo: document.body,
      props: { controller },
    })
    const reasons = [
      {
        kind: 'export',
        scope: { kind: 'all' },
      },
      {
        kind: 'remove-model',
        modelId: 'model-a' as ModelId,
      },
      { kind: 'clear-workspace' },
      {
        kind: 'switch-editor-mode',
        targetMode: 'json',
      },
    ] as const

    for (const reason of reasons) {
      const result = controller.gateway.resolveDraft({
        currentUuid: 'object-a' as ObjectUuid,
        currentModelId: 'model-a' as ModelId,
        reason,
      })
      await nextTick()
      expect(document.body.textContent).toContain('需要处理')
      controller.settle('apply')
      await expect(result).resolves.toBe('apply')
      await flushPromises()
    }

    const dirty = controller.gateway.confirmDiscardDirtyModels([
      'model-a' as ModelId,
      'model-b' as ModelId,
    ])
    await nextTick()
    expect(document.body.textContent).toContain('2 个模型')
    controller.settle(true)
    await expect(dirty).resolves.toBe(true)
    await flushPromises()

    const warnings = controller.gateway.confirmExportWarnings([
      { code: 'material', message: '材质警告' },
    ])
    await nextTick()
    controller.settle(true)
    await expect(warnings).resolves.toBe(true)
    wrapper.unmount()
    controller.dispose()
  })

  it('settles active and queued prompts safely on disposal and after disposal', async () => {
    const controller = createEditorDialogController()
    const first = controller.gateway.resolveDraft({
      currentUuid: 'object-a' as ObjectUuid,
      currentModelId: 'model-a' as ModelId,
      reason: {
        kind: 'selection',
        targetUuid: null,
      },
    })
    const second = controller.gateway.confirmDiscardDirtyModels([
      'model-a' as ModelId,
    ])

    controller.restoreFocus()
    controller.dispose()
    controller.dispose()

    await expect(first).resolves.toBe('cancel')
    await expect(second).resolves.toBe(false)
    controller.cancelCurrent()
    controller.settle(true)

    await expect(
      controller.gateway.confirmExportWarnings([]),
    ).resolves.toBe(false)
    await expect(
      controller.gateway.resolveDraft({
        currentUuid: 'object-a' as ObjectUuid,
        currentModelId: 'model-a' as ModelId,
        reason: { kind: 'clear-workspace' },
      }),
    ).resolves.toBe('cancel')
  })

  it('creates and disposes an owned controller when no controller is supplied', () => {
    const wrapper = mount(EditorDialogHost, {
      attachTo: document.body,
    })

    expect(
      (
        wrapper.vm as unknown as {
          gateway: unknown
        }
      ).gateway,
    ).toBeDefined()
    wrapper.unmount()
  })

  it('does not dispose an externally owned controller when the host remounts', async () => {
    const controller = createEditorDialogController()
    const dispose = vi.spyOn(controller, 'dispose')
    const wrapper = mount(EditorDialogHost, {
      props: { controller },
      attachTo: document.body,
    })

    wrapper.unmount()
    expect(dispose).not.toHaveBeenCalled()

    const pending = controller.gateway.confirmDiscardDirtyModels([
      'model-1' as ModelId,
    ])
    controller.settle(true)
    await expect(pending).resolves.toBe(true)
    controller.dispose()
  })
})
