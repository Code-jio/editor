import { LoadingManager, type BufferGeometry } from 'three'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import type { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import dracoWrapperUrl from 'three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js?url'
import dracoWasmUrl from 'three/examples/jsm/libs/draco/gltf/draco_decoder.wasm?url'
import basisWrapperUrl from 'three/examples/jsm/libs/basis/basis_transcoder.js?url'
import basisWasmUrl from 'three/examples/jsm/libs/basis/basis_transcoder.wasm?url'

import type { AdapterInput } from './ModelImportAdapter'
import type { GltfCancellation } from './gltfCancellation'

export interface GltfDecoderOptions {
  configureKtx2Loader?: (loader: KTX2Loader) => void
  parseTimeoutMs?: number
}

// GLTFLoader itself calls this pinned DRACOLoader API, although @types/three
// omits it. Tracking its returned promise keeps decoder jobs in the attempt's
// activity boundary when a different glTF dependency fails first.
type TrackedDracoLoader = DRACOLoader & {
  decoderPending: Promise<void> | null
  decodeDracoFile: (...args: unknown[]) => Promise<unknown>
  _getWorker: (...args: number[]) => Promise<Worker>
  _loadLibrary: (url: string, responseType: string) => Promise<string | ArrayBuffer>
}

function observeWorker(worker: Worker, scope: GltfCancellation): void {
  const fail = (event: Event): void => {
    event.preventDefault()
    scope.cancel(new Error(event instanceof ErrorEvent && event.message
      ? `glTF decoder worker failed: ${event.message}`
      : `glTF decoder worker ${event.type}.`))
  }
  worker.addEventListener('error', fail)
  worker.addEventListener('messageerror', fail)
}

async function decoderAsset(url: string, scope: GltfCancellation): Promise<ArrayBuffer> {
  const response = await fetch(url, { signal: scope.signal })
  if (!response.ok) throw new Error(`Decoder asset request failed (${response.status}): ${url}`)
  return response.arrayBuffer()
}

function trackDracoJobs(draco: TrackedDracoLoader, input: AdapterInput, scope: GltfCancellation): void {
  const getWorker = draco._getWorker.bind(draco)
  const observed = new WeakSet<Worker>()
  draco._getWorker = async (...args) => {
    scope.signal.throwIfAborted()
    const worker = await getWorker(...args)
    if (scope.signal.aborted) {
      worker.terminate()
      throw scope.signal.reason
    }
    if (!observed.has(worker)) {
      observed.add(worker)
      observeWorker(worker, scope)
    }
    return worker
  }
  const decode = draco.decodeDracoFile.bind(draco)
  draco.decodeDracoFile = (...args) => {
    scope.signal.throwIfAborted()
    const onLoad = args[1] as (geometry: BufferGeometry) => void
    args[1] = (geometry: BufferGeometry) => {
      if (scope.signal.aborted) geometry.dispose()
      else onLoad(geometry)
    }
    const key = 'editor:draco-decode'
    input.manager.itemStart(key)
    let finished = false
    const finish = (): void => {
      if (finished) return
      finished = true
      input.manager.itemEnd(key)
    }
    scope.onAbort(finish)
    try {
      return scope.run(decode(...args)).catch((error: unknown) => {
        const onError = args[5]
        if (typeof onError === 'function') onError(error)
      }).finally(finish)
    } catch (error) {
      finish()
      throw error
    }
  }
}

function trackKtxJobs(ktx2: KTX2Loader, input: AdapterInput, scope: GltfCancellation): void {
  const createWorker = ktx2.workerPool.workerCreator.bind(ktx2.workerPool)
  ktx2.workerPool.setWorkerCreator(() => {
    scope.signal.throwIfAborted()
    const worker = createWorker()
    observeWorker(worker, scope)
    return worker
  })
  const parse = ktx2.parse.bind(ktx2)
  ktx2.parse = (buffer, onLoad, onError) => {
    scope.signal.throwIfAborted()
    const key = 'editor:basis-decode'
    input.manager.itemStart(key)
    let finished = false
    const finish = (): void => {
      if (finished) return
      finished = true
      input.manager.itemEnd(key)
    }
    const fail = (error: unknown): void => {
      try {
        input.manager.itemError(`${key}: ${error instanceof Error ? error.message : String(error)}`)
        onError?.(error)
      } finally {
        finish()
      }
    }
    scope.onAbort(finish)
    try {
      parse(buffer, (texture) => {
        if (scope.signal.aborted) {
          texture.dispose()
          finish()
          return
        }
        if (texture.premultiplyAlpha) {
          texture.dispose()
          fail(new Error('KHR_texture_basisu 不支持预乘 alpha 的 KTX2 纹理。'))
          return
        }
        try { onLoad?.(texture) } finally { finish() }
      }, fail)
    } catch (error) {
      finish()
      throw error
    }
  }
}

export async function configureGltfDecoders(
  loader: GLTFLoader,
  used: ReadonlySet<string>,
  input: AdapterInput,
  options: GltfDecoderOptions,
  cleanup: (action: () => void) => void,
  scope: GltfCancellation,
): Promise<void> {
  scope.signal.throwIfAborted()
  if (used.has('KHR_draco_mesh_compression')) {
    // This manager is never exposed to model-controlled URLs.
    const draco = new DRACOLoader(new LoadingManager())
      .setDecoderPath({ js: dracoWrapperUrl, wasm: dracoWasmUrl })
      .setWorkerLimit(2) as TrackedDracoLoader
    let disposed = false
    const dispose = (): void => {
      if (disposed) return
      disposed = true
      draco.dispose()
    }
    cleanup(dispose)
    scope.onAbort(dispose)
    // Avoid FileLoader's cross-manager in-flight request deduplication: aborting
    // this attempt must not abort another import's shared decoder fetch.
    draco._loadLibrary = async (url, responseType) => {
      const bytes = await decoderAsset(url, scope)
      return responseType === 'text' ? new TextDecoder().decode(bytes) : bytes
    }
    draco.preload()
    await draco.decoderPending
    if (scope.signal.aborted) {
      // A completed initialization can create its Blob URL after cancellation.
      draco.dispose()
      throw scope.signal.reason
    }
    trackDracoJobs(draco, input, scope)
    loader.setDRACOLoader(draco)
  }
  if (used.has('EXT_meshopt_compression') || used.has('KHR_meshopt_compression')) {
    const { MeshoptDecoder } = await import('three/addons/libs/meshopt_decoder.module.js')
    await MeshoptDecoder.ready
    scope.signal.throwIfAborted()
    loader.setMeshoptDecoder(MeshoptDecoder)
  }
  if (used.has('KHR_texture_basisu')) {
    if (options.configureKtx2Loader === undefined) {
      throw new Error('KTX2/Basis 纹理需要已初始化的 WebGL 视口。')
    }
    const assetBytes = await Promise.all([
      decoderAsset(basisWrapperUrl, scope), decoderAsset(basisWasmUrl, scope),
    ])
    scope.signal.throwIfAborted()
    const assetUrls = assetBytes.map((bytes) => URL.createObjectURL(new Blob([bytes])))
    let assetsReleased = false
    const releaseAssets = (): void => {
      if (assetsReleased) return
      assetsReleased = true
      for (const url of assetUrls) URL.revokeObjectURL(url)
    }
    cleanup(releaseAssets)
    scope.onAbort(releaseAssets)
    const assetManager = new LoadingManager()
    const prefix = 'editor-basis-assets/'
    const assets = new Map([
      [`${prefix}basis_transcoder.js`, assetUrls[0]!],
      [`${prefix}basis_transcoder.wasm`, assetUrls[1]!],
    ])
    assetManager.setURLModifier((url) => {
      const asset = assets.get(url)
      if (asset === undefined) throw new Error(`Unexpected decoder asset: ${url}`)
      return asset
    })
    const ktx2 = new KTX2Loader(assetManager).setTranscoderPath(prefix).setWorkerLimit(2)
    options.configureKtx2Loader(ktx2)
    // KTX2Loader.dispose decrements its active-loader count; register disposal
    // only after init has incremented that count, including rejected init.
    const initialized = ktx2.init()
    let disposed = false
    const dispose = (): void => {
      if (disposed) return
      disposed = true
      ktx2.dispose()
    }
    cleanup(dispose)
    scope.onAbort(dispose)
    try { await initialized } finally { releaseAssets() }
    if (scope.signal.aborted) {
      // dispose() has already adjusted Three's active-loader count. Only revoke
      // the late initialization URL; calling dispose twice would corrupt it.
      if (ktx2.workerSourceURL) URL.revokeObjectURL(ktx2.workerSourceURL)
      throw scope.signal.reason
    }
    // From this point onward, all model texture URLs use the strict bundle
    // resolver. Decoder asset privileges are never granted to that resolver.
    ktx2.manager = input.manager
    trackKtxJobs(ktx2, input, scope)
    loader.setKTX2Loader(ktx2)
  }
  scope.signal.throwIfAborted()
}
