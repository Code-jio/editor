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
