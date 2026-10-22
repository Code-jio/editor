import type { LasPointData, LasWorkerMessage } from './types'

export interface LasWorkerOptions {
  signal?: AbortSignal
  registerCleanup?: (cleanup: () => void) => void
  reportProgress?: (progress: number | null) => void
  workerFactory?: () => Worker
  timeoutMs?: number
}

const cancelled = (): DOMException => new DOMException('Model import was cancelled.', 'AbortError')

/** One disposable worker per import bounds memory and makes synchronous WASM cancellable. */
export function decodeLas(bytes: ArrayBuffer, options: LasWorkerOptions = {}): Promise<LasPointData> {
  if (options.signal?.aborted) return Promise.reject(cancelled())
  return new Promise((resolve, reject) => {
    let worker: Worker | undefined
    let timeout: ReturnType<typeof setTimeout> | undefined
    let settled = false
    const finish = (result?: LasPointData, error?: unknown): void => {
      if (settled) return
      settled = true
      options.signal?.removeEventListener('abort', cancel)
      if (timeout !== undefined) clearTimeout(timeout)
      try {
        if (worker) {
          worker.onmessage = null
          worker.onerror = null
          worker.onmessageerror = null
          worker.terminate()
        }
      } catch (cleanupError) {
        reject(new AggregateError(error === undefined ? [cleanupError] : [error, cleanupError], 'LAS worker cleanup failed.', { cause: error }))
        return
      }
      if (error !== undefined) reject(error)
      else if (result !== undefined) resolve(result)
      else reject(new Error('LAS decoder returned no points.'))
    }
    const cancel = (): void => finish(undefined, cancelled())
    try {
      worker = options.workerFactory?.() ?? new Worker(new URL('./lasImport.worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = (event: MessageEvent<LasWorkerMessage>) => {
        try {
          const message = event.data
          if (message.type === 'progress') options.reportProgress?.(message.value)
          else if (message.type === 'result') finish(message.result)
          else if (message.type === 'error') finish(undefined, new Error(message.message))
          else finish(undefined, new Error('Unexpected LAS decoder response.'))
        } catch (error) { finish(undefined, error) }
      }
      worker.onerror = (event) => {
        event.preventDefault()
        finish(undefined, new Error(event.message || 'LAS worker failed.'))
      }
      worker.onmessageerror = () => finish(undefined, new Error('LAS worker response could not be read.'))
      options.signal?.addEventListener('abort', cancel, { once: true })
      options.registerCleanup?.(cancel)
      if (options.signal?.aborted) cancel()
      if (settled) return
      const timeoutMs = options.timeoutMs ?? 120_000
      timeout = setTimeout(() => finish(undefined, new Error(`LAS decoding timed out after ${timeoutMs} ms.`)), timeoutMs)
      worker.postMessage(bytes, [bytes])
    } catch (error) { finish(undefined, error) }
  })
}
