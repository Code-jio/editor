import { afterEach, describe, expect, it, vi } from 'vitest'

import { yieldForPaint, type PaintOpportunityScheduler } from '@/editor/yieldForPaint'

function schedulerHarness(visible = true, hasFrame = true) {
  let frame: (() => void) | undefined
  const cancelFrame = vi.fn(() => { frame = undefined })
  const scheduler: PaintOpportunityScheduler = {
    isVisible: () => visible,
    requestFrame: hasFrame ? (callback) => {
      frame = callback
      return cancelFrame
    } : undefined,
    scheduleTask: (callback, delay) => {
      const timer = setTimeout(callback, delay)
      return () => clearTimeout(timer)
    },
  }
  return { scheduler, cancelFrame, runFrame: () => frame?.() }
}

afterEach(() => vi.useRealTimers())

describe('yieldForPaint', () => {
  it('yields through a task in the default non-browser environment', async () => {
    vi.useFakeTimers()
    const waiting = yieldForPaint()
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(0)
    await waiting
    expect(vi.getTimerCount()).toBe(0)
  })

  it('waits for a task after the frame and cleans the fallback and abort listener', async () => {
    vi.useFakeTimers()
    const harness = schedulerHarness()
    const controller = new AbortController()
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    const finished = vi.fn()
    const waiting = yieldForPaint(controller.signal, harness.scheduler).then(finished)
    await Promise.resolve()
    expect(finished).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)
    harness.runFrame()
    await Promise.resolve()
    expect(finished).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(0)
    await waiting
    expect(finished).toHaveBeenCalledOnce()
    expect(harness.cancelFrame).toHaveBeenCalledOnce()
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([[false, true], [true, false]])('uses a task when visible=%s and RAF=%s', async (visible, hasFrame) => {
    vi.useFakeTimers()
    const harness = schedulerHarness(visible, hasFrame)
    const waiting = yieldForPaint(undefined, harness.scheduler)
    await vi.advanceTimersByTimeAsync(0)
    await waiting
    expect(harness.cancelFrame).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('bounds the wait if the tab stops delivering frames', async () => {
    vi.useFakeTimers()
    const harness = schedulerHarness()
    const waiting = yieldForPaint(undefined, harness.scheduler)
    await vi.advanceTimersByTimeAsync(100)
    await waiting
    expect(harness.cancelFrame).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([false, true])('cancels pending work after frame=%s', async (afterFrame) => {
    vi.useFakeTimers()
    const harness = schedulerHarness()
    const controller = new AbortController()
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    const waiting = yieldForPaint(controller.signal, harness.scheduler)
    const reason = new DOMException('Cancelled by test', 'AbortError')
    const expected = expect(waiting).rejects.toBe(reason)
    if (afterFrame) harness.runFrame()
    controller.abort(reason)
    await expected
    expect(harness.cancelFrame).toHaveBeenCalledOnce()
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not schedule anything for a signal already cancelled', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    controller.abort()
    const harness = schedulerHarness()
    await expect(yieldForPaint(controller.signal, harness.scheduler)).rejects.toBe(controller.signal.reason)
    expect(harness.cancelFrame).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cleans the fallback and listener if frame scheduling fails', async () => {
    vi.useFakeTimers()
    const harness = schedulerHarness()
    const controller = new AbortController()
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    const reason = new Error('Frame scheduling failed')
    harness.scheduler.requestFrame = () => { throw reason }
    await expect(yieldForPaint(controller.signal, harness.scheduler)).rejects.toBe(reason)
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
    expect(vi.getTimerCount()).toBe(0)
  })
})
