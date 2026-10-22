export interface PaintOpportunityScheduler {
  isVisible(): boolean
  requestFrame?: (callback: () => void) => () => void
  scheduleTask(callback: () => void, delayMs: number): () => void
}

const browserScheduler: PaintOpportunityScheduler = {
  isVisible: () => typeof document !== 'undefined' && document.visibilityState === 'visible',
  requestFrame: typeof globalThis.requestAnimationFrame === 'function'
    ? (callback) => {
        const handle = globalThis.requestAnimationFrame(callback)
        return () => globalThis.cancelAnimationFrame(handle)
      }
    : undefined,
  scheduleTask: (callback, delayMs) => {
    const handle = setTimeout(callback, delayMs)
    return () => clearTimeout(handle)
  },
}

/** Give the loading UI a paint opportunity before synchronous model parsers run. */
export function yieldForPaint(
  signal?: AbortSignal,
  scheduler: PaintOpportunityScheduler = browserScheduler,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false
    let cancelFrame: (() => void) | undefined
    let cancelTask: (() => void) | undefined
    let cancelFallback: (() => void) | undefined

    const finish = (error?: unknown): void => {
      if (settled) return
      settled = true
      cancelFrame?.()
      cancelTask?.()
      cancelFallback?.()
      signal?.removeEventListener('abort', abort)
      if (error === undefined) resolve()
      else reject(error)
    }
    const abort = (): void => finish(signal?.reason ?? new DOMException('Model import was cancelled.', 'AbortError'))

    if (signal?.aborted) {
      abort()
      return
    }
    signal?.addEventListener('abort', abort, { once: true })

    try {
      if (!scheduler.isVisible() || scheduler.requestFrame === undefined) {
        cancelTask = scheduler.scheduleTask(() => finish(), 0)
      } else {
        // A tab can become hidden after this check and stop delivering frames.
        cancelFallback = scheduler.scheduleTask(() => finish(), 100)
        cancelFrame = scheduler.requestFrame(() => {
          if (settled) return
          cancelFallback?.()
          cancelFallback = undefined
          // Resolving inside rAF would run promise continuations before paint.
          cancelTask = scheduler.scheduleTask(() => finish(), 0)
        })
      }
    } catch (error) {
      finish(error)
    }
  })
}
