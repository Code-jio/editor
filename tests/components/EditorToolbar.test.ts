import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import EditorToolbar from '@/components/editor/EditorToolbar.vue'
import type { OperationAvailability } from '@/stores/editorStore'

function availability(
  overrides: Partial<OperationAvailability> = {},
): OperationAvailability {
  return {
    canAddBatch: true,
    canSelectLoadedModels: true,
    canApplyUserData: true,
    canExportAll: true,
    canExportSelected: true,
    canRemoveSelectedModel: true,
    canClearWorkspace: true,
    canRetryQueueItems: true,
    canRemoveQueueItems: true,
    canUseViewport: true,
    ...overrides,
  }
}

describe('EditorToolbar', () => {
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

  it('keeps a keyboard-operable multi-file input and preserves file order', async () => {
    const wrapper = mount(EditorToolbar, {
      props: {
        availability: availability(),
        modelCount: 0,
        queueCount: 0,
        queueTrayOpen: false,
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
