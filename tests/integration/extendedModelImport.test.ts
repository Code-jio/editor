import * as THREE from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import dracoUrl from '../fixtures/generated/compressed/draco.glb?url'
import meshoptUrl from '../fixtures/generated/compressed/meshopt.glb?url'
import meshoptKhrUrl from '../fixtures/generated/compressed/meshopt-khr.glb?url'
import ktx2Url from '../fixtures/generated/compressed/ktx2.glb?url'
import asciiStlUrl from '../fixtures/generated/geometry/triangle-ascii.stl?url'
import binaryStlUrl from '../fixtures/generated/geometry/triangle-binary.stl?url'
import asciiPlyUrl from '../fixtures/generated/geometry/quad-ascii.ply?url'
import binaryPlyUrl from '../fixtures/generated/geometry/quad-binary.ply?url'
import asciiPointsUrl from '../fixtures/generated/geometry/points-ascii.ply?url'
import binaryPointsUrl from '../fixtures/generated/geometry/points-binary.ply?url'
import basisWasmUrl from 'three/examples/jsm/libs/basis/basis_transcoder.wasm?url'
import { ModelImportService } from '@/services/import/ModelImportService'
import { GltfImportAdapter } from '@/services/import/adapters/GltfImportAdapter'
import { createResourceBundle } from '@/services/import/ResourceBundle'
import { disposeCollectedModelResources } from '@/editor/ResourceRegistry'
import type { ImportedModel, LoadQueueItem, ModelSource, BatchId, ResourceBundleId, QueueItemId } from '@/types/editor'

const disposals: (() => void)[] = []
afterEach(() => {
  for (const dispose of disposals.splice(0).reverse()) dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function importFile(file: File, service = new ModelImportService(), signal?: AbortSignal): Promise<ImportedModel> {
  const bundle = createResourceBundle({
    batchId: 'batch-extended-import' as BatchId,
    bundleId: 'bundle-extended-import' as ResourceBundleId,
    files: [file],
  })
  disposals.push(() => bundle.release())
  const main = bundle.listMainFiles()[0]!
  const attempt = bundle.createAttempt(main)
  disposals.push(() => attempt.dispose())
  const item: LoadQueueItem = {
    batchId: bundle.batchId, bundleId: bundle.bundleId,
    queueItemId: 'queue-extended-import' as QueueItemId,
    mainFile: main, format: main.extension as ModelSource['format'],
    stableOrder: 0, attempt: 0, status: 'loading', phase: 'reading',
    progress: null, warnings: [], error: null,
  }
  const result = await service.import(item, attempt, {
    workspaceGeneration: 1, operationId: 'extended-import',
    signal,
    reportPhase: () => undefined, reportProgress: () => undefined,
  })
  disposals.push(() => disposeCollectedModelResources(result.resources))
  return result
}

async function fixture(url: string, name: string): Promise<File> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Fixture unavailable: ${url}`)
  return new File([await response.arrayBuffer()], name)
}

function webglService(): ModelImportService {
  const renderer = new THREE.WebGLRenderer()
  disposals.push(() => { renderer.dispose(); renderer.forceContextLoss() })
  return new ModelImportService({ configureKtx2Loader: (loader) => { loader.detectSupport(renderer) } })
}

describe('real browser mesh and compression import', () => {
  it.each([
    ['Draco', dracoUrl, 'draco'],
    ['EXT meshopt', meshoptUrl, 'meshopt'],
    ['KHR meshopt', meshoptKhrUrl, 'meshopt-khr'],
    ['KTX2/Basis', ktx2Url, 'ktx2'],
  ])('decodes %s geometry, metadata, texture and releases decoder workers', async (_label, url, codec) => {
    const file = await fixture(url, `${codec}.glb`)
    const terminate = vi.spyOn(Worker.prototype, 'terminate')
    const imported = await importFile(file, codec === 'ktx2' ? webglService() : new ModelImportService())
    const mesh = imported.root.getObjectByName('CompressedTriangle') as THREE.Mesh
    expect(mesh).toBeDefined()
    expect(mesh.userData).toMatchObject({ fixture: 'owned-compressed-triangle', editable: true, codec })
    expect(imported.statistics.triangleCount).toBe(1)
    const bounds = new THREE.Box3().setFromObject(imported.root)
    expect(bounds.min.toArray()).toEqual([-0.5, -0.5, 0])
    expect(bounds.max.toArray()).toEqual([0.5, 0.5, 0])
    const texture = [...imported.resources.textures][0]!
    expect(texture.image).toMatchObject({ width: 8, height: 8 })
    if (codec === 'ktx2' || codec === 'draco') expect(terminate).toHaveBeenCalled()
    expect(imported.warnings).toEqual([])
  })

  it.each([
    [asciiStlUrl, 'triangle-ascii.stl', 1, 'Mesh'],
    [binaryStlUrl, 'triangle-binary.stl', 1, 'Mesh'],
    [asciiPlyUrl, 'quad-ascii.ply', 2, 'Mesh'],
    [binaryPlyUrl, 'quad-binary.ply', 2, 'Mesh'],
    [asciiPointsUrl, 'points-ascii.ply', 0, 'Points'],
    [binaryPointsUrl, 'points-binary.ply', 0, 'Points'],
  ])('imports %s through the strict service', async (url, name, triangles, objectType) => {
    const imported = await importFile(await fixture(url as string, name as string))
    expect(imported.root.type).toBe(objectType)
    expect(imported.statistics.triangleCount).toBe(triangles)
    const bounds = new THREE.Box3().setFromObject(imported.root)
    expect(bounds.min.toArray()).toEqual([0, 0, 0])
    expect(bounds.max.toArray()).toEqual([2, 1, 0])
  })

  it('requires a live WebGL capability detector only for KTX2 models', async () => {
    await expect(importFile(await fixture(ktx2Url, 'ktx2.glb'))).rejects.toMatchObject({
      code: 'MODEL_PARSE_FAILED', technicalMessage: expect.stringContaining('WebGL'),
    })
  })

  it('waits for delayed Draco work after a different texture dependency fails', async () => {
    const source = await fixture(dracoUrl, 'broken-image.glb')
    const bytes = new Uint8Array(await source.arrayBuffer())
    const signature = [137, 80, 78, 71, 13, 10, 26, 10]
    const image = bytes.findIndex((_byte, start) => signature.every((value, offset) => bytes[start + offset] === value))
    expect(image).toBeGreaterThan(0)
    bytes[image] = 0
    const post = Worker.prototype.postMessage
    let postedDecode = false
    vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(function (this: Worker, ...args: Parameters<Worker['postMessage']>) {
      if (args[0]?.type === 'decode') {
        setTimeout(() => {
          postedDecode = true
          Reflect.apply(post, this, args)
        }, 30)
        return
      }
      Reflect.apply(post, this, args)
    })
    const terminate = Worker.prototype.terminate
    const termination: boolean[] = []
    vi.spyOn(Worker.prototype, 'terminate').mockImplementation(function (this: Worker) {
      termination.push(postedDecode)
      terminate.call(this)
    })
    await expect(importFile(new File([bytes], 'broken-image.glb'))).rejects.toMatchObject({ code: 'MODEL_PARSE_FAILED' })
    expect(termination).toEqual([true])
  })

  it('reports decoder asset failures without starting a worker', async () => {
    const file = await fixture(dracoUrl, 'decoder-failure.glb')
    const originalFetch = globalThis.fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      return url.includes('draco_decoder.wasm') ? new Response('', { status: 503 }) : originalFetch(input, init)
    })
    await expect(importFile(file)).rejects.toMatchObject({ code: 'MODEL_PARSE_FAILED' })
  })

  it.each([
    ['Draco', dracoUrl, 'draco_wasm_wrapper.js', 'draco_decoder.wasm', false],
    ['Basis', ktx2Url, 'basis_transcoder.js', 'basis_transcoder.wasm', true],
  ])('aborts a pending %s WASM request when its wrapper initialization fails', async (_name, url, wrapper, wasm, basis) => {
    const file = await fixture(url as string, 'init-failure.glb')
    const originalFetch = globalThis.fetch
    let siblingStarted = false
    let siblingAborted = false
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const requested = String(input)
      if (requested.includes(wrapper as string)) return Promise.resolve(new Response('', { status: 503 }))
      if (!requested.includes(wasm as string)) return originalFetch(input, init)
      siblingStarted = true
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          siblingAborted = true
          reject(init.signal?.reason)
        }, { once: true })
      })
    })
    await expect(importFile(file, basis ? webglService() : new ModelImportService())).rejects.toMatchObject({
      code: 'MODEL_PARSE_FAILED', technicalMessage: expect.stringContaining('503'),
    })
    expect(siblingStarted).toBe(true)
    expect(siblingAborted).toBe(true)
  })

  it.each([
    ['Draco', dracoUrl, false], ['Basis', ktx2Url, true],
  ])('turns a crashed %s worker into a settled failure and permits the next import', async (_name, url, basis) => {
    const file = await fixture(url, 'crash.glb')
    const NativeWorker = Worker
    let terminations = 0
    vi.stubGlobal('Worker', class extends NativeWorker {
      constructor(_url: string | URL, options?: WorkerOptions) {
        const source = URL.createObjectURL(new Blob(['throw new Error("Injected decoder worker crash")']))
        super(source, options)
        URL.revokeObjectURL(source)
      }
      override terminate(): void { terminations += 1; super.terminate() }
    })
    const originalCreate = URL.createObjectURL
    const service = basis ? webglService() : new ModelImportService()
    await expect(importFile(file, service)).rejects.toMatchObject({ code: 'MODEL_PARSE_FAILED', technicalMessage: expect.stringContaining('decoder worker failed') })
    expect(terminations).toBeGreaterThan(0)
    expect(URL.createObjectURL).toBe(originalCreate)
    vi.unstubAllGlobals()
    expect((await importFile(file, service)).statistics.triangleCount).toBe(1)
  })

  it.each([
    ['Draco', dracoUrl, false], ['Basis', ktx2Url, true],
  ])('cancels an unresponsive %s worker, clears its URL hook, and permits the next import', async (_name, url, basis) => {
    const file = await fixture(url, 'cancel.glb')
    const NativeWorker = Worker
    let terminations = 0
    let created!: () => void
    const ready = new Promise<void>((resolve) => { created = resolve })
    vi.stubGlobal('Worker', class extends NativeWorker {
      constructor(_url: string | URL, options?: WorkerOptions) {
        const source = URL.createObjectURL(new Blob(['self.onmessage = () => {}']))
        super(source, options)
        URL.revokeObjectURL(source)
        created()
      }
      override terminate(): void { terminations += 1; super.terminate() }
    })
    const originalCreate = URL.createObjectURL
    const controller = new AbortController()
    const service = basis ? webglService() : new ModelImportService()
    const result = importFile(file, service, controller.signal)
    const rejection = expect(result).rejects.toMatchObject({ code: 'MODEL_PARSE_FAILED' })
    await ready
    controller.abort()
    await rejection
    expect(terminations).toBeGreaterThan(0)
    expect(URL.createObjectURL).toBe(originalCreate)
    vi.unstubAllGlobals()
    expect((await importFile(file, service)).statistics.triangleCount).toBe(1)
  })

  it('bounds an unresponsive decoder with a parsing deadline', async () => {
    const file = await fixture(dracoUrl, 'timeout.glb')
    const NativeWorker = Worker
    let terminations = 0
    vi.stubGlobal('Worker', class extends NativeWorker {
      constructor(_url: string | URL, options?: WorkerOptions) {
        const source = URL.createObjectURL(new Blob(['self.onmessage = () => {}']))
        super(source, options)
        URL.revokeObjectURL(source)
      }
      override terminate(): void { terminations += 1; super.terminate() }
    })
    const originalCreate = URL.createObjectURL
    await expect(importFile(file, new ModelImportService({ adapters: [new GltfImportAdapter({ parseTimeoutMs: 150 })] }))).rejects.toMatchObject({ code: 'MODEL_PARSE_FAILED', technicalMessage: expect.stringContaining('timed out') })
    expect(terminations).toBeGreaterThan(0)
    expect(URL.createObjectURL).toBe(originalCreate)
  })

  it('cancels decoder initialization before a delayed asset response', async () => {
    const file = await fixture(dracoUrl, 'cancel-init.glb')
    const originalFetch = globalThis.fetch
    let requested!: () => void
    const ready = new Promise<void>((resolve) => { requested = resolve })
    const controller = new AbortController()
    let fetchAborted = false
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (!String(input).includes('draco_decoder.wasm')) return originalFetch(input, init)
      requested()
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { fetchAborted = true; reject(init.signal?.reason) }, { once: true })
      })
    })
    const pending = importFile(file, new ModelImportService(), controller.signal)
    const rejection = expect(pending).rejects.toMatchObject({ code: 'MODEL_PARSE_FAILED' })
    await ready
    controller.abort()
    await rejection
    expect(fetchAborted).toBe(true)
  })

  it('disposes a glTF root that resolves after cancellation', async () => {
    const geometry = new THREE.BoxGeometry()
    const texture = new THREE.Texture()
    const material = new THREE.MeshBasicMaterial({ map: texture })
    const root = new THREE.Group()
    root.add(new THREE.Mesh(geometry, material))
    const geometryDisposed = vi.spyOn(geometry, 'dispose')
    const materialDisposed = vi.spyOn(material, 'dispose')
    const textureDisposed = vi.spyOn(texture, 'dispose')
    let resolveParse!: (result: GLTF) => void
    let started!: () => void
    const ready = new Promise<void>((resolve) => { started = resolve })
    vi.spyOn(GLTFLoader.prototype, 'parseAsync').mockImplementation(() => {
      started()
      return new Promise<GLTF>((resolve) => { resolveParse = resolve })
    })
    const controller = new AbortController()
    const originalCreate = URL.createObjectURL
    const result = importFile(new File(['{"asset":{"version":"2.0"}}'], 'late.gltf'), new ModelImportService(), controller.signal)
    const rejection = expect(result).rejects.toMatchObject({ code: 'MODEL_PARSE_FAILED' })
    await ready
    controller.abort()
    await rejection
    expect(URL.createObjectURL).toBe(originalCreate)
    resolveParse({ scene: root, scenes: [root], animations: [] } as unknown as GLTF)
    await vi.waitFor(() => expect(geometryDisposed).toHaveBeenCalledOnce())
    expect(materialDisposed).toHaveBeenCalledOnce()
    expect(textureDisposed).toHaveBeenCalledOnce()
  })

  it('rejects KTX2 alpha conventions outside KHR_texture_basisu', async () => {
    const file = await fixture(ktx2Url, 'premultiplied.glb')
    const bytes = new Uint8Array(await file.arrayBuffer())
    const ktxSignature = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb]
    const ktx = bytes.findIndex((_byte, start) => ktxSignature.every((value, offset) => bytes[start + offset] === value))
    expect(ktx).toBeGreaterThan(0)
    const dfdOffset = new DataView(bytes.buffer).getUint32(ktx + 48, true)
    bytes[ktx + dfdOffset + 15]! |= 1
    await expect(importFile(new File([bytes], 'premultiplied.glb'), webglService())).rejects.toMatchObject({ code: 'MODEL_PARSE_FAILED', technicalMessage: expect.stringContaining('预乘 alpha') })
  })

  it('rejects unsupported required extensions and reports optional ones', async () => {
    const json = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [] }], extensionsUsed: ['VENDOR_unsupported'] }
    await expect(importFile(new File([JSON.stringify({ ...json, extensionsRequired: ['VENDOR_unsupported'] })], 'required.gltf'))).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
    const imported = await importFile(new File([JSON.stringify(json)], 'optional.gltf'))
    expect(imported.warnings).toEqual([expect.objectContaining({ code: 'UNSUPPORTED_OPTIONAL_GLTF_EXTENSION' })])
  })

  it('does not grant decoder asset URLs to model dependencies', async () => {
    const assetUrl = new URL(basisWasmUrl, location.href).href
    const document = {
      asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      buffers: [{ uri: assetUrl, byteLength: 36 }], bufferViews: [{ buffer: 0, byteLength: 36 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    }
    const request = vi.spyOn(globalThis, 'fetch')
    await expect(importFile(new File([JSON.stringify(document)], 'forged.gltf'))).rejects.toMatchObject({ code: 'REMOTE_DEPENDENCY_BLOCKED' })
    expect(request.mock.calls.some(([url]) => String(url).includes('basis_transcoder'))).toBe(false)
  })
})
