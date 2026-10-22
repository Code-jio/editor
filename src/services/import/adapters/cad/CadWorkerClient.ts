import occtScriptUrl from 'occt-import-js/dist/occt-import-js.js?url'
import occtWasmUrl from 'occt-import-js/dist/occt-import-js.wasm?url'
import ifcWasmUrl from 'web-ifc/web-ifc.wasm?url'

// web-ifc 0.0.78 exports the WASM subpath, but not its browser IIFE.
// Import the installed, pinned file as an asset; never bundle its CommonJS shim.
import ifcScriptUrl from '../../../../../node_modules/web-ifc/web-ifc-api-iife.js?url'
import workerSource from './cadImport.worker.js?raw'
import type { CadFormat, CadSceneData, CadWorkerMessage, CadWorkerRequest } from './types'

export interface CadWorkerOptions {
  signal?: AbortSignal
  registerCleanup?: (cleanup: () => void) => void
  reportProgress?: (progress: number | null) => void
  workerFactory?: (url: string) => Worker
  timeoutMs?: number
}

export function cadImportCancelled(): DOMException {
  return new DOMException('Model import was cancelled.', 'AbortError')
}

export function decodeCadModel(
  format: CadFormat,
  fileName: string,
  bytes: ArrayBuffer,
  options: CadWorkerOptions = {},
): Promise<CadSceneData> {
  if (options.signal?.aborted) return Promise.reject(cadImportCancelled())

  return new Promise((resolve, reject) => {
    let worker: Worker | undefined
    let objectUrl: string | undefined
    let timeout: ReturnType<typeof setTimeout> | undefined
    let settled = false
    const finish = (result?: CadSceneData, error?: unknown): void => {
      if (settled) return
      settled = true
      options.signal?.removeEventListener('abort', cancel)
      if (timeout !== undefined) clearTimeout(timeout)
      const cleanupErrors: unknown[] = []
      try {
        if (worker !== undefined) {
          worker.onmessage = null
          worker.onerror = null
          worker.onmessageerror = null
          worker.terminate()
        }
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError)
      }
      try {
        if (objectUrl !== undefined) URL.revokeObjectURL(objectUrl)
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError)
      }
      if (cleanupErrors.length > 0) {
        reject(new AggregateError(
          error === undefined ? cleanupErrors : [error, ...cleanupErrors],
          error === undefined ? 'CAD worker cleanup failed.' : 'CAD decoding and worker cleanup both failed.',
          { cause: error },
        ))
      } else if (error !== undefined) reject(error)
      else if (result !== undefined) resolve(result)
      else reject(new Error('The CAD decoder returned no scene.'))
    }
    const cancel = (): void => finish(undefined, cadImportCancelled())

    try {
      objectUrl = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }))
      worker = options.workerFactory?.(objectUrl) ?? new Worker(objectUrl)
      worker.onmessage = (event: MessageEvent<CadWorkerMessage>) => {
        try {
          const message = event.data
          if (message.type === 'progress') options.reportProgress?.(message.value)
          else if (message.type === 'result') finish(message.result)
          else if (message.type === 'error') finish(undefined, new Error(message.message))
          else finish(undefined, new Error('Unexpected CAD decoder response.'))
        } catch (error) {
          finish(undefined, error)
        }
      }
      worker.onerror = (event) => {
        event.preventDefault()
        finish(undefined, new Error(event.message || 'CAD decoder worker failed.'))
      }
      worker.onmessageerror = () => finish(undefined, new Error('CAD decoder response could not be read.'))
      options.signal?.addEventListener('abort', cancel, { once: true })
      options.registerCleanup?.(cancel)
      if (options.signal?.aborted) cancel()
      if (settled) return
      const timeoutMs = options.timeoutMs ?? 120_000
      timeout = setTimeout(() => finish(undefined, new Error(`CAD decoding timed out after ${timeoutMs} ms.`)), timeoutMs)
      const request: CadWorkerRequest = {
        format,
        fileName,
        bytes,
        scriptUrl: new URL(format === 'ifc' ? ifcScriptUrl : occtScriptUrl, location.href).href,
        wasmUrl: new URL(format === 'ifc' ? ifcWasmUrl : occtWasmUrl, location.href).href,
      }
      worker.postMessage(request, [bytes])
    } catch (error) {
      finish(undefined, error)
    }
  })
}
