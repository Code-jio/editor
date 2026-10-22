import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ModelViewport from '@/components/editor/ModelViewport.vue'
import type { ModelViewportPort } from '@/components/editor/ModelViewport.vue'

interface ObserverRecord {
  callback: ResizeObserverCallback
  observe: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
}

const observers: ObserverRecord[] = []
const resolutionQueries: {
  media: string
  addEventListener: ReturnType<typeof vi.fn>
  removeEventListener: ReturnType<typeof vi.fn>
}[] = []

class ControlledResizeObserver implements ResizeObserver {
  readonly observe = vi.fn()
  readonly unobserve = vi.fn()
  readonly disconnect = vi.fn()

  constructor(readonly callback: ResizeObserverCallback) {
    observers.push({
      callback,
      observe: this.observe,
      disconnect: this.disconnect,
    })
  }
}

function resizeEntry(
  target: Element,
  width: number,
  height: number,
): ResizeObserverEntry {
  return {
    target,
    contentRect: {
      width,
      height,
      x: 0,
      y: 0,
      top: 0,
      right: width,
      bottom: height,
      left: 0,
      toJSON: () => ({}),
    },
    borderBoxSize: [],
    contentBoxSize: [],
    devicePixelContentBoxSize: [],
  }
}

function viewportPort(
  overrides: Partial<ModelViewportPort> = {},
): ModelViewportPort {
  return {
    mountViewport: vi.fn((element: HTMLElement) => {
      const canvas = document.createElement('canvas')
      canvas.dataset.engineCanvas = 'true'
      element.append(canvas)
    }),
    unmountViewport: vi.fn(),
    resizeViewport: vi.fn(),
    setTransformInteractionEnabled: vi.fn(),
    requestViewportSelection: vi.fn(async () => true),
    appendFiles: vi.fn(),
    ...overrides,
  }
}

describe('ModelViewport', () => {
  beforeEach(() => {
    observers.length = 0
    resolutionQueries.length = 0
    vi.stubGlobal('ResizeObserver', ControlledResizeObserver)
    vi.stubGlobal('devicePixelRatio', 1)
    vi.stubGlobal('matchMedia', vi.fn((media: string) => {
      const query = { media, addEventListener: vi.fn(), removeEventListener: vi.fn() }
      resolutionQueries.push(query)
      return query
    }))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('mounts the supplied viewport port, hides its canvas from assistive tech, and unmounts only the viewport', () => {
    const port = viewportPort()
    const wrapper = mount(ModelViewport, {
      attachTo: document.body,
      props: {
        port,
        hasModels: true,
      },
    })
    const host = wrapper.get('[data-testid="model-viewport-canvas"]')

    expect(port.mountViewport).toHaveBeenCalledOnce()
    expect(port.mountViewport).toHaveBeenCalledWith(host.element)
    expect(host.get('canvas').attributes('aria-hidden')).toBe('true')
    expect(host.get('canvas').attributes('tabindex')).toBe('-1')
    expect(observers).toHaveLength(1)
    expect(observers[0]!.observe).toHaveBeenCalledWith(host.element)

    wrapper.unmount()

    expect(observers[0]!.disconnect).toHaveBeenCalledOnce()
    expect(port.unmountViewport).toHaveBeenCalledOnce()
    expect('dispose' in port).toBe(false)
  })

  it('forwards positive ResizeObserver CSS rectangles and ignores zero-sized frames', () => {
    const port = viewportPort()
    const wrapper = mount(ModelViewport, {
      props: {
        port,
        hasModels: true,
      },
    })
    const host = wrapper.get('[data-testid="model-viewport-canvas"]').element
    const observer = observers[0]!

    observer.callback([resizeEntry(host, 913.5, 517.25)], {} as ResizeObserver)
    observer.callback([resizeEntry(host, 0, 517.25)], {} as ResizeObserver)
    observer.callback([resizeEntry(host, 913.5, 0)], {} as ResizeObserver)

    expect(port.resizeViewport).toHaveBeenCalledOnce()
    expect(port.resizeViewport).toHaveBeenCalledWith(913.5, 517.25)
    wrapper.unmount()
  })

  it('resizes unchanged CSS dimensions on DPR changes and rearms the resolution query', () => {
    const port = viewportPort()
    const wrapper = mount(ModelViewport, { props: { port, hasModels: true } })
    const host = wrapper.get('[data-testid="model-viewport-canvas"]').element
    observers[0]!.callback([resizeEntry(host, 913.5, 517.25)], {} as ResizeObserver)
    vi.mocked(port.resizeViewport).mockClear()
    const firstQuery = resolutionQueries[0]!
    expect(firstQuery.media).toBe('(resolution: 1dppx)')
    const firstChange = firstQuery.addEventListener.mock.calls[0]![1] as () => void

    vi.stubGlobal('devicePixelRatio', 2)
    firstChange()

    expect(port.resizeViewport).toHaveBeenCalledExactlyOnceWith(913.5, 517.25)
    expect(firstQuery.removeEventListener).toHaveBeenCalledExactlyOnceWith('change', firstChange)
    const secondQuery = resolutionQueries[1]!
    expect(secondQuery.media).toBe('(resolution: 2dppx)')
    vi.stubGlobal('devicePixelRatio', 1.5)
    const secondChange = secondQuery.addEventListener.mock.calls[0]![1] as () => void
    secondChange()
    expect(port.resizeViewport).toHaveBeenCalledTimes(2)
    expect(resolutionQueries[2]!.media).toBe('(resolution: 1.5dppx)')
    wrapper.unmount()
  })

  it('uses window resize as a DPR fallback without repeating work at the same ratio', () => {
    vi.stubGlobal('matchMedia', undefined)
    const port = viewportPort()
    const wrapper = mount(ModelViewport, { props: { port, hasModels: true } })
    const host = wrapper.get('[data-testid="model-viewport-canvas"]').element
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(resizeEntry(host, 800, 500).contentRect)

    window.dispatchEvent(new Event('resize'))
    expect(port.resizeViewport).not.toHaveBeenCalled()
    vi.stubGlobal('devicePixelRatio', 2)
    window.dispatchEvent(new Event('resize'))
    expect(port.resizeViewport).toHaveBeenCalledExactlyOnceWith(800, 500)
    window.dispatchEvent(new Event('resize'))
    expect(port.resizeViewport).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  it('releases window and resolution listeners and ignores late callbacks after unmount', () => {
    const port = viewportPort()
    const remove = vi.spyOn(window, 'removeEventListener')
    const wrapper = mount(ModelViewport, { props: { port, hasModels: true } })
    const host = wrapper.get('[data-testid="model-viewport-canvas"]').element
    const observer = observers[0]!
    observer.callback([resizeEntry(host, 800, 500)], {} as ResizeObserver)
    vi.mocked(port.resizeViewport).mockClear()
    const query = resolutionQueries[0]!
    const change = query.addEventListener.mock.calls[0]![1] as () => void

    wrapper.unmount()
    vi.stubGlobal('devicePixelRatio', 2)
    change()
    window.dispatchEvent(new Event('resize'))
    observer.callback([resizeEntry(host, 800, 500)], {} as ResizeObserver)

    expect(query.removeEventListener).toHaveBeenCalledExactlyOnceWith('change', change)
    expect(remove).toHaveBeenCalledWith('resize', change)
    expect(port.resizeViewport).not.toHaveBeenCalled()
    expect(port.unmountViewport).toHaveBeenCalledOnce()
  })

  it('ignores DPR changes when the viewport has no positive dimensions', () => {
    const port = viewportPort()
    const wrapper = mount(ModelViewport, { props: { port, hasModels: true } })
    const host = wrapper.get('[data-testid="model-viewport-canvas"]').element
    const observer = observers[0]!
    observer.callback([resizeEntry(host, 800, 500)], {} as ResizeObserver)
    observer.callback([resizeEntry(host, 0, 0)], {} as ResizeObserver)
    vi.mocked(port.resizeViewport).mockClear()
    vi.stubGlobal('devicePixelRatio', 2)
    window.dispatchEvent(new Event('resize'))
    expect(port.resizeViewport).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('reports DPR resize errors without preventing later ownership cleanup', () => {
    const failure = new Error('DPR resize failed')
    const port = viewportPort({ resizeViewport: vi.fn(() => { throw failure }) })
    const wrapper = mount(ModelViewport, { props: { port, hasModels: true } })
    const host = wrapper.get('[data-testid="model-viewport-canvas"]').element
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(resizeEntry(host, 800, 500).contentRect)
    vi.stubGlobal('devicePixelRatio', 2)
    window.dispatchEvent(new Event('resize'))
    expect(wrapper.emitted('selection-error')).toEqual([[failure]])
    wrapper.unmount()
    expect(port.unmountViewport).toHaveBeenCalledOnce()
  })

  it('removes partially installed listeners if resolution observation fails during mount', async () => {
    const failure = new Error('media listener unavailable')
    const removeQueryListener = vi.fn()
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      addEventListener: () => { throw failure },
      removeEventListener: removeQueryListener,
    })))
    const remove = vi.spyOn(window, 'removeEventListener')
    const port = viewportPort()
    const wrapper = mount(ModelViewport, { props: { port, hasModels: true } })
    await nextTick()
    expect(wrapper.get('[role="alert"]').text()).toContain('三维视口无法初始化')
    expect(remove).toHaveBeenCalledWith('resize', expect.any(Function))
    expect(removeQueryListener).toHaveBeenCalledWith('change', expect.any(Function))
    expect(port.unmountViewport).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  it('enables transform interaction only while the owned viewport is active and usable', async () => {
    const port = viewportPort()
    const wrapper = mount(ModelViewport, {
      props: {
        port,
        hasModels: true,
      },
    })

    expect(port.setTransformInteractionEnabled).toHaveBeenCalledWith(true)

    await wrapper.setProps({ disabled: true })
    expect(port.setTransformInteractionEnabled).toHaveBeenLastCalledWith(false)

    await wrapper.setProps({ disabled: false })
    expect(port.setTransformInteractionEnabled).toHaveBeenLastCalledWith(true)

    wrapper.unmount()
    expect(port.setTransformInteractionEnabled).toHaveBeenLastCalledWith(false)
  })

  it('forwards pointer client coordinates through the session-compatible port', async () => {
    const port = viewportPort()
    const wrapper = mount(ModelViewport, {
      props: {
        port,
        hasModels: true,
      },
    })

    await wrapper
      .get('[data-testid="model-viewport-canvas"]')
      .trigger('click', { clientX: 312, clientY: 147 })

    expect(port.requestViewportSelection).toHaveBeenCalledOnce()
    expect(port.requestViewportSelection).toHaveBeenCalledWith(312, 147)
  })

  it('emits rejected selection intents without leaving an unhandled promise', async () => {
    const failure = Object.freeze({ code: 'CONFIRMATION_FAILED' })
    const port = viewportPort({
      requestViewportSelection: vi.fn(() => Promise.reject(failure)),
    })
    const wrapper = mount(ModelViewport, {
      props: {
        port,
        hasModels: true,
      },
    })

    await wrapper
      .get('[data-testid="model-viewport-canvas"]')
      .trigger('click', { clientX: 19, clientY: 31 })
    await flushPromises()

    expect(wrapper.emitted('selection-error')).toEqual([[failure]])
  })

  it('forwards every dropped File in browser order and prevents navigation', async () => {
    const port = viewportPort()
    const wrapper = mount(ModelViewport, {
      props: {
        port,
        hasModels: false,
      },
    })
    const glb = new File(['glb'], 'machine.glb')
    const bin = new File(['bin'], 'mesh.bin')
    const png = new File(['png'], 'checker.png')
    const drop = new Event('drop', {
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperty(drop, 'dataTransfer', {
      value: {
        files: [glb, bin, png],
      },
    })
    wrapper.get('[aria-label="三维模型视口"]').element.dispatchEvent(drop)
    await nextTick()

    expect(drop.defaultPrevented).toBe(true)
    expect(port.appendFiles).toHaveBeenCalledOnce()
    expect(port.appendFiles).toHaveBeenCalledWith([glb, bin, png])
  })

  it('renders an instructive empty state and gives WebGL errors precedence', async () => {
    const port = viewportPort()
    const wrapper = mount(ModelViewport, {
      props: {
        port,
        hasModels: false,
      },
    })

    expect(wrapper.get('[data-testid="viewport-empty-state"]').text()).toContain(
      '拖入模型',
    )
    expect(wrapper.get('[data-testid="viewport-empty-state"]').text()).toContain(
      '模型、纹理和配套 JSON 可一起拖入',
    )
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)

    await wrapper.setProps({
      webglError: 'WebGL 初始化失败，请检查图形驱动。',
    })

    expect(wrapper.find('[data-testid="viewport-empty-state"]').exists()).toBe(
      false,
    )
    expect(wrapper.get('[role="alert"]').text()).toContain(
      'WebGL 初始化失败，请检查图形驱动。',
    )
  })

  it('releases a partial mount exactly once and reports cleanup failures safely', async () => {
    const cleanupFailure = new Error('cleanup failed')
    const port = viewportPort({
      mountViewport: vi.fn((element: HTMLElement) => {
        element.append(document.createElement('canvas'))
        throw new Error('context unavailable')
      }),
      unmountViewport: vi.fn(() => {
        throw cleanupFailure
      }),
    })
    const wrapper = mount(ModelViewport, {
      props: {
        port,
        hasModels: false,
      },
    })
    await nextTick()

    expect(wrapper.get('[role="alert"]').text()).toContain(
      '三维视口无法初始化',
    )
    expect(wrapper.get('[role="alert"]').text()).not.toContain(
      'context unavailable',
    )
    expect(port.unmountViewport).toHaveBeenCalledOnce()
    expect(wrapper.emitted('selection-error')).toEqual([[cleanupFailure]])

    wrapper.unmount()

    expect(port.unmountViewport).toHaveBeenCalledOnce()
  })

  it('rolls back a mounted viewport when ResizeObserver construction fails', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor() {
          throw new Error('observer unavailable')
        }
      },
    )
    const port = viewportPort()
    const wrapper = mount(ModelViewport, {
      props: {
        port,
        hasModels: false,
      },
    })
    await nextTick()

    expect(wrapper.get('[role="alert"]').text()).toContain(
      '三维视口无法初始化',
    )
    expect(port.unmountViewport).toHaveBeenCalledOnce()

    wrapper.unmount()
    expect(port.unmountViewport).toHaveBeenCalledOnce()
  })

  it('disconnects an observer whose observe call fails before releasing the viewport', async () => {
    const disconnect = vi.fn()
    const observeFailure = new Error('observe failed')
    vi.stubGlobal(
      'ResizeObserver',
      class {
        readonly disconnect = disconnect
        readonly observe = vi.fn(() => {
          throw observeFailure
        })
        readonly unobserve = vi.fn()
      },
    )
    const port = viewportPort()
    const wrapper = mount(ModelViewport, {
      props: {
        port,
        hasModels: false,
      },
    })
    await nextTick()

    expect(wrapper.get('[role="alert"]').text()).toContain(
      '三维视口无法初始化',
    )
    expect(disconnect).toHaveBeenCalledOnce()
    expect(port.unmountViewport).toHaveBeenCalledOnce()

    wrapper.unmount()
    expect(disconnect).toHaveBeenCalledOnce()
    expect(port.unmountViewport).toHaveBeenCalledOnce()
  })
})
