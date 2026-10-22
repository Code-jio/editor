import createLazPerf from 'laz-perf/lib/worker/laz-perf.js'
import wasmUrl from 'laz-perf/lib/worker/laz-perf.wasm?url'

import { parseLasRecords, readLasHeader } from './parseLas'
import type { LasDecoder, LasWorkerMessage } from './types'

const worker = self as unknown as {
  onmessage: ((event: MessageEvent<ArrayBuffer>) => Promise<void>) | null
  postMessage: (message: LasWorkerMessage, transfer?: Transferable[]) => void
}

worker.onmessage = async (event) => {
  try {
    const header = readLasHeader(event.data)
    const laz = header.compressed
      ? await createLazPerf({ locateFile: () => new URL(wasmUrl, self.location.href).href }) as LasDecoder
      : undefined
    const result = parseLasRecords(event.data, laz, (value) => worker.postMessage({ type: 'progress', value }))
    const transfers = Object.values(result.attributes).map((attribute) => attribute.array.buffer as ArrayBuffer)
    worker.postMessage({ type: 'result', result }, transfers)
  } catch (error) {
    worker.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}
