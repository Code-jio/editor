import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import EditorShell from '@/components/editor/EditorShell.vue'
import type { EditorLayoutState } from '@/stores/editorStore'

enableAutoUnmount(afterEach)

const layout: EditorLayoutState = {
  leftPanelWidth: 300,
  rightPanelWidth: 380,
  queueTrayOpen: false,
}

describe('EditorShell', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('owns the desktop grid, accessible resizing, and bottom tray slot', async () => {
    const wrapper = mount(EditorShell, {
      props: {
        layout,
        viewportWidth: 1280,
        canAddBatch: true,
        hasModels: true,
        feedback: [
          {
            id: 'webgl-failure',
            level: 'error',
            title: '视口初始化失败',
            detail: '请检查图形加速设置',
            persistent: true,
          },
        ],
      },
      slots: {
        toolbar: '<div data-slot="toolbar" />',
        tree: '<div data-slot="tree" />',
        viewport: '<div data-slot="viewport" />',
        inspector: '<div data-slot="inspector" />',
        queue: '<div data-slot="queue" />',
        status: '<div data-slot="status" />',
      },
    })

    expect(wrapper.get('.editor-shell').attributes('style')).toContain(
      '--left-panel-width: 300px',
    )
    expect(wrapper.find('[data-slot="queue"]').exists()).toBe(true)
    expect(wrapper.find('[data-slot="tree"]').exists()).toBe(true)
    expect(wrapper.find('[data-slot="inspector"]').exists()).toBe(true)
    expect(wrapper.get('[role="alert"]').text()).toContain('视口初始化失败')
    await wrapper.get('[aria-label="关闭消息：视口初始化失败"]').trigger(
      'click',
    )
    expect(wrapper.emitted('dismiss-feedback')).toEqual([
      ['webgl-failure'],
    ])

    const leftSeparator = wrapper.get(
      '[role="separator"][aria-label="调整场景树宽度"]',
    )
    await leftSeparator.trigger('keydown', { key: 'ArrowRight' })
    await leftSeparator.trigger('keydown', {
      key: 'ArrowRight',
      shiftKey: true,
    })
    await leftSeparator.trigger('dblclick')

    expect(wrapper.emitted('update:layout')).toEqual([
      [{ ...layout, leftPanelWidth: 310 }],
      [{ ...layout, leftPanelWidth: 340 }],
      [{ ...layout, leftPanelWidth: 300 }],
    ])
  })

  it('supports the right keyboard bounds, pointer resizing, and listener cleanup', async () => {
    const layoutListener = vi.fn()
    const wrapper = mount(EditorShell, {
      props: {
        layout,
        viewportWidth: 1280,
        canAddBatch: true,
        hasModels: true,
        busy: true,
        busyLabel: '正在生成 GLB',
      },
      attrs: {
        'onUpdate:layout': layoutListener,
      },
    })
    const rightSeparator = wrapper.get(
      '[role="separator"][aria-label="调整 userData 面板宽度"]',
    )

    await rightSeparator.trigger('keydown', { key: 'Home' })
    await rightSeparator.trigger('keydown', { key: 'End' })
    await rightSeparator.trigger('keydown', { key: 'ArrowLeft' })
    await rightSeparator.trigger('keydown', { key: 'Escape' })
    await rightSeparator.trigger('dblclick')
    const busyStatus = wrapper.get('[role="status"]')
    expect(busyStatus.text()).toContain('正在生成 GLB')
    expect(busyStatus.attributes('data-interaction-blocking')).toBe('false')

    const beforePointer = layoutListener.mock.calls.length
    rightSeparator.element.dispatchEvent(
      new MouseEvent('pointerdown', {
        bubbles: true,
        button: 0,
        clientX: 500,
      }),
    )
    await wrapper.vm.$nextTick()
    window.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 450 }),
    )
    expect(layoutListener).toHaveBeenCalledTimes(beforePointer + 1)
    expect(wrapper.emitted('update:layout')?.at(-1)).toEqual([
      { ...layout, rightPanelWidth: 430 },
    ])

    wrapper.unmount()
    window.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 400 }),
    )
    expect(layoutListener).toHaveBeenCalledTimes(beforePointer + 1)
  })

  it('uses measured window width and ignores disabled or non-file drags', async () => {
    const originalWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 900,
    })
    const wrapper = mount(EditorShell, {
      props: {
        layout,
        canAddBatch: false,
        hasModels: true,
      },
    })

    window.dispatchEvent(new Event('resize'))
    await wrapper.vm.$nextTick()
    expect(wrapper.classes()).toContain('editor-shell--compact')

    await wrapper.get('.editor-shell').trigger('dragenter', {
      dataTransfer: { files: [], types: ['text/plain'] },
    })
    await wrapper.get('.editor-shell').trigger('drop', {
      dataTransfer: { files: [new File(['a'], 'blocked.glb')] },
    })
    expect(wrapper.emitted('add-files')).toBeUndefined()

    await wrapper.setProps({ canAddBatch: true, viewportWidth: 1280 })
    await wrapper.get('.editor-shell').trigger('dragenter', {
      dataTransfer: { files: [], types: ['Files'] },
    })
    expect(wrapper.get('[data-testid="drop-overlay"]').classes()).toContain(
      'model-drop-overlay--active',
    )
    await wrapper.get('.editor-shell').trigger('dragleave')
    expect(wrapper.get('[data-testid="drop-overlay"]').classes()).not.toContain(
      'model-drop-overlay--active',
    )

    wrapper.unmount()
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: originalWidth,
    })
  })

  it('accepts a full-workspace drop in stable browser order and reveals the overlay', async () => {
    const wrapper = mount(EditorShell, {
      props: {
        layout,
        viewportWidth: 1280,
        canAddBatch: true,
        hasModels: false,
      },
    })
    const first = new File(['a'], 'first.gltf')
    const second = new File(['b'], 'second.bin')

    await wrapper.get('.editor-shell').trigger('dragenter', {
      dataTransfer: { files: [first, second] },
    })
    expect(wrapper.get('[data-testid="drop-overlay"]').classes()).toContain(
      'model-drop-overlay--active',
    )

    await wrapper.get('.editor-shell').trigger('drop', {
      dataTransfer: { files: [first, second] },
    })

    expect(wrapper.emitted('add-files')).toEqual([[[first, second]]])
    expect(wrapper.get('[data-testid="drop-overlay"]').classes()).not.toContain(
      'model-drop-overlay--active',
    )

    const dependency = new File(['c'], 'texture.png')
    const picker = wrapper.get<HTMLInputElement>(
      '[data-testid="drop-overlay"] input[type="file"]',
    )
    Object.defineProperty(picker.element, 'files', {
      configurable: true,
      value: [dependency],
    })
    await picker.trigger('change')
    expect(wrapper.emitted('add-files')).toEqual([
      [[first, second]],
      [[dependency]],
    ])
  })

  it('uses one sidebar at a time below 1024px and blocks unsupported widths below 800px', async () => {
    const wrapper = mount(EditorShell, {
      props: {
        layout,
        viewportWidth: 900,
        canAddBatch: true,
        hasModels: true,
      },
      slots: {
        tree: '<div data-slot="tree" />',
        inspector: '<div data-slot="inspector" />',
        dialogs: '<div data-slot="dialogs" />',
      },
    })

    expect(wrapper.classes()).toContain('editor-shell--compact')
    expect(wrapper.get('[role="group"]').attributes('aria-label')).toBe(
      '侧栏面板',
    )
    expect(wrapper.find('[data-slot="tree"]').exists()).toBe(true)
    expect(wrapper.find('[data-slot="inspector"]').exists()).toBe(false)

    await wrapper.get('button[name="show-inspector"]').trigger('click')
    expect(
      wrapper.get('button[name="show-inspector"]').attributes(
        'aria-pressed',
      ),
    ).toBe('true')
    expect(wrapper.find('[data-slot="tree"]').exists()).toBe(false)
    expect(wrapper.find('[data-slot="inspector"]').exists()).toBe(true)

    await wrapper.setProps({ viewportWidth: 799 })
    expect(wrapper.get('[role="alert"]').text()).toContain('扩大浏览器窗口')
    expect(wrapper.find('.editor-shell__workbench').exists()).toBe(false)
    expect(wrapper.find('[data-slot="inspector"]').exists()).toBe(false)
    expect(wrapper.find('[data-slot="dialogs"]').exists()).toBe(true)
    expect(wrapper.find('button').exists()).toBe(false)
  })

  it('does not append a viewport-owned drop a second time', async () => {
    const wrapper = mount(EditorShell, {
      props: {
        layout,
        viewportWidth: 1280,
        canAddBatch: true,
        hasModels: true,
      },
      slots: {
        viewport: '<section class="model-viewport"><span data-drop-child /></section>',
      },
    })
    const file = new File(['glb'], 'owned.glb')

    await wrapper.get('[data-drop-child]').trigger('drop', {
      dataTransfer: { files: [file], types: ['Files'] },
    })

    expect(wrapper.emitted('add-files')).toBeUndefined()
  })

  it('fits both panels to narrow desktops without forgetting the wide-window preferences', async () => {
    const wrapper = mount(EditorShell, {
      props: {
        layout: { ...layout, leftPanelWidth: 460, rightPanelWidth: 560 },
        viewportWidth: 1440,
        canAddBatch: true,
        hasModels: true,
      },
    })
    const left = wrapper.get('[aria-label="调整场景树宽度"]')
    const right = wrapper.get('[aria-label="调整 userData 面板宽度"]')
    await wrapper.setProps({ viewportWidth: 1024 })
    const leftWidth = Number(left.attributes('aria-valuenow'))
    const rightWidth = Number(right.attributes('aria-valuenow'))
    expect(leftWidth).toBeGreaterThanOrEqual(240)
    expect(rightWidth).toBeGreaterThanOrEqual(320)
    expect(1024 - leftWidth - rightWidth - 16).toBe(320)
    expect(wrapper.emitted('update:layout')).toBeUndefined()
    await left.trigger('keydown', { key: 'End' })
    expect(wrapper.emitted('update:layout')?.at(-1)).toEqual([
      { ...layout, leftPanelWidth: leftWidth, rightPanelWidth: rightWidth },
    ])
    await wrapper.setProps({ viewportWidth: 1440 })
    expect(left.attributes('aria-valuenow')).toBe('460')
    expect(right.attributes('aria-valuenow')).toBe('560')
  })

  it('resizes the compact inspector from its right edge and keeps desktop preferences separate', async () => {
    const wrapper = mount(EditorShell, {
      props: { layout, viewportWidth: 800, canAddBatch: true, hasModels: true },
    })
    await wrapper.get('button[name="show-inspector"]').trigger('click')
    const edge = wrapper.get('[aria-label="调整 userData 面板宽度"]')
    expect(edge.attributes('aria-valuemin')).toBe('320')
    expect(edge.attributes('aria-valuemax')).toBe('472')
    await edge.trigger('keydown', { key: 'End' })
    expect(edge.attributes('aria-valuenow')).toBe('472')
    await edge.trigger('keydown', { key: 'ArrowLeft', shiftKey: true })
    expect(edge.attributes('aria-valuenow')).toBe('432')
    await edge.trigger('keydown', { key: 'Home' })
    await edge.trigger('keydown', { key: 'ArrowLeft' })
    expect(edge.attributes('aria-valuenow')).toBe('320')
    await edge.trigger('dblclick')
    expect(edge.attributes('aria-valuenow')).toBe('320')
    expect(wrapper.emitted('update:layout')).toBeUndefined()
    await wrapper.setProps({ viewportWidth: 1440 })
    expect(wrapper.get('[aria-label="调整场景树宽度"]').attributes('aria-valuenow')).toBe('300')
    expect(wrapper.get('[aria-label="调整 userData 面板宽度"]').attributes('aria-valuenow')).toBe('380')
  })

  it('ignores other pointers and releases resizing on cancellation, blur and layout changes', async () => {
    const wrapper = mount(EditorShell, {
      props: { layout, viewportWidth: 1440, canAddBatch: true, hasModels: true },
    })
    const target = wrapper.get('[aria-label="调整场景树宽度"]').element
    const dispatchPointer = (element: EventTarget, type: string, pointerId: number, clientX: number): void => {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientX })
      Object.defineProperty(event, 'pointerId', { value: pointerId })
      element.dispatchEvent(event)
    }
    dispatchPointer(target, 'pointerdown', 1, 300)
    dispatchPointer(window, 'pointermove', 2, 400)
    dispatchPointer(window, 'pointerup', 2, 400)
    expect(wrapper.emitted('update:layout')).toBeUndefined()
    dispatchPointer(window, 'pointermove', 1, 350)
    expect(wrapper.emitted('update:layout')).toHaveLength(1)
    for (const finish of ['pointercancel', 'blur', 'viewport'] as const) {
      if (finish === 'pointercancel') dispatchPointer(window, 'pointercancel', 1, 350)
      else if (finish === 'blur') window.dispatchEvent(new Event('blur'))
      else await wrapper.setProps({ viewportWidth: 1024 })
      await wrapper.vm.$nextTick()
      expect(wrapper.classes()).not.toContain('editor-shell--resizing')
      dispatchPointer(window, 'pointermove', 1, 440)
      expect(wrapper.emitted('update:layout')).toHaveLength(1)
      if (finish !== 'viewport') dispatchPointer(target, 'pointerdown', 1, 300)
    }
  })
})
