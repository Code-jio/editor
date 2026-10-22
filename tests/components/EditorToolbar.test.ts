import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import EditorToolbar from '@/components/editor/EditorToolbar.vue'
import type { OperationAvailability } from '@/stores/editorStore'

function availability(
  overrides: Partial<OperationAvailability> = {},
): OperationAvailability {
  return {
    canUndo: true,
    canRedo: true,
    canAddBatch: true,
    canSelectLoadedModels: true,
    canApplyUserData: true,
    canExportAll: true,
    canExportSelected: true,
    canRemoveSelectedModel: true,
    canClearWorkspace: true,
    canRetryQueueItems: true,
    canRemoveQueueItems: true,
    canTransformSelection: true,
    canResetSelectedTransform: true,
    canUseViewport: true,
    ...overrides,
  }
}

describe('EditorToolbar', () => {
  it('dismisses format support with Escape or outside pointer input while preserving focus intent', async () => {
    const wrapper = mount(EditorToolbar, {
      attachTo: document.body,
      props: {
        availability: availability(), modelCount: 1,
        queueCount: 0, queueTrayOpen: false, transformMode: 'translate',
      },
    })
    const outsideButton = document.createElement('button')
    document.body.append(outsideButton)

    try {
      const details = wrapper.get<HTMLDetailsElement>('.import-capabilities')
      const summary = wrapper.get<HTMLElement>('.import-capabilities summary')

      summary.element.click()
      expect(details.element.open).toBe(true)
      await wrapper.get('.import-capabilities__panel').trigger('pointerdown')
      expect(details.element.open).toBe(true)

      outsideButton.focus()
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', bubbles: true,
      }))
      expect(details.element.open).toBe(false)
      expect(document.activeElement).toBe(summary.element)

      summary.element.click()
      outsideButton.focus()
      outsideButton.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      expect(details.element.open).toBe(false)
      expect(document.activeElement).toBe(outsideButton)
    } finally {
      wrapper.unmount()
      outsideButton.remove()
    }
  })

  it('exposes accessible undo and redo controls with availability', async () => {
    const wrapper = mount(EditorToolbar, { props: {
      availability: availability({ canRedo: false }), modelCount: 1,
      queueCount: 0, queueTrayOpen: false, transformMode: 'translate',
    } })
    expect(wrapper.get('button[name="undo"]').text()).toBe('撤销')
    expect(wrapper.get('button[name="redo"]').text()).toBe('重做')
    await wrapper.get('button[name="undo"]').trigger('click')
    await wrapper.get('button[name="redo"]').trigger('click')
    expect(wrapper.emitted('undo')).toHaveLength(1)
    expect(wrapper.emitted('redo')).toBeUndefined()
  })

  it('reflects the operation matrix and emits only enabled intentions', async () => {
    const wrapper = mount(EditorToolbar, {
      props: {
        availability: availability({
          canExportAll: false,
          canRemoveSelectedModel: false,
        }),
        modelCount: 2,
        queueCount: 3,
        queueTrayOpen: false,
        transformMode: 'translate',
      },
    })

    expect(
      wrapper.get('button[name="export-all"]').attributes('disabled'),
    ).toBeDefined()
    expect(
      wrapper.get('button[name="remove-selected-model"]').attributes(
        'disabled',
      ),
    ).toBeDefined()
    expect(wrapper.get('[aria-label="加载队列，3 项"]').text()).toContain('3')

    await wrapper.get('button[name="export-selected"]').trigger('click')
    await wrapper.get('button[name="export-all"]').trigger('click')
    await wrapper.get('button[name="remove-selected-model"]').trigger('click')
    await wrapper.get('[aria-label="加载队列，3 项"]').trigger('click')

    expect(wrapper.emitted('export-selected')).toHaveLength(1)
    expect(wrapper.emitted('export-all')).toBeUndefined()
    expect(wrapper.emitted('remove-selected-model')).toBeUndefined()
    expect(wrapper.emitted('toggle-queue')).toHaveLength(1)
  })

  it('emits every enabled scene and viewport command and opens the file picker', async () => {
    const pickerSpy = vi
      .spyOn(HTMLInputElement.prototype, 'click')
      .mockImplementation(() => undefined)
    const wrapper = mount(EditorToolbar, {
      props: {
        availability: availability(),
        modelCount: 1,
        queueCount: 0,
        queueTrayOpen: true,
        transformMode: 'translate',
      },
    })

    for (const name of [
      'add-files',
      'export-all',
      'export-selected',
      'remove-selected-model',
      'clear-workspace',
      'fit-view',
      'focus-selection',
    ]) {
      await wrapper.get(`button[name="${name}"]`).trigger('click')
    }

    expect(pickerSpy).toHaveBeenCalledOnce()
    expect(wrapper.emitted('export-all')).toHaveLength(1)
    expect(wrapper.emitted('export-selected')).toHaveLength(1)
    expect(wrapper.emitted('remove-selected-model')).toHaveLength(1)
    expect(wrapper.emitted('clear-workspace')).toHaveLength(1)
    expect(wrapper.emitted('fit-view')).toHaveLength(1)
    expect(wrapper.emitted('focus-selection')).toHaveLength(1)
    pickerSpy.mockRestore()
  })

  it('emits enabled transform modes and reset while exposing the active mode', async () => {
    const wrapper = mount(EditorToolbar, {
      props: {
        availability: availability(),
        modelCount: 1,
        queueCount: 0,
        queueTrayOpen: false,
        transformMode: 'rotate',
      },
    })

    expect(
      wrapper.get('button[name="transform-rotate"]').attributes(
        'aria-pressed',
      ),
    ).toBe('true')
    expect(
      wrapper.get('button[name="transform-translate"]').attributes(
        'aria-pressed',
      ),
    ).toBe('false')

    await wrapper.get('button[name="transform-translate"]').trigger('click')
    await wrapper.get('button[name="reset-selected-transform"]').trigger('click')
    expect(wrapper.emitted('transform-mode')).toEqual([['translate']])
    expect(wrapper.emitted('reset-selected-transform')).toHaveLength(1)

    await wrapper.setProps({
      availability: availability({
        canTransformSelection: false,
        canResetSelectedTransform: false,
      }),
    })
    for (const name of [
      'transform-translate',
      'transform-rotate',
      'transform-scale',
      'reset-selected-transform',
    ]) {
      expect(
        wrapper.get(`button[name="${name}"]`).attributes('disabled'),
      ).toBeDefined()
    }
  })

  it('keeps a keyboard-operable multi-file input and preserves file order', async () => {
    const wrapper = mount(EditorToolbar, {
      props: {
        availability: availability(),
        modelCount: 0,
        queueCount: 0,
        queueTrayOpen: false,
        transformMode: 'translate',
      },
    })
    const input = wrapper.get<HTMLInputElement>('input[type="file"]')
    const first = new File(['a'], 'first.glb')
    const second = new File(['b'], 'second.obj')

    expect(input.attributes('multiple')).toBeDefined()
    expect(input.attributes('accept')).toContain('.glb')
    expect(input.attributes('accept')).toContain('.obj')

    Object.defineProperty(input.element, 'files', {
      configurable: true,
      value: [first, second],
    })
    await input.trigger('change')

    expect(wrapper.emitted('add-files')).toEqual([[[first, second]]])
    expect(input.element.value).toBe('')

    await wrapper.setProps({
      availability: availability({ canAddBatch: false }),
    })
    Object.defineProperty(input.element, 'files', {
      configurable: true,
      value: [first],
    })
    await input.trigger('change')
    expect(wrapper.emitted('add-files')).toEqual([[[first, second]]])
  })
})
