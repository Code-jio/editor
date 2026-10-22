import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import ambiguousAUrl from '../fixtures/generated/ambiguous-dependency/a/mesh.bin?url'
import ambiguousBUrl from '../fixtures/generated/ambiguous-dependency/b/mesh.bin?url'
import ambiguousGltfUrl from '../fixtures/generated/ambiguous-dependency/model.gltf?url'
import brokenGlbUrl from '../fixtures/generated/broken.glb?url'
import fbxModelUrl from '../fixtures/generated/fbx/model.fbx?url'
import fbxTextureUrl from '../fixtures/generated/fbx/textures/checker.png?url'
import gltfMeshUrl from '../fixtures/generated/gltf/mesh.bin?url'
import gltfModelUrl from '../fixtures/generated/gltf/model.gltf?url'
import gltfTextureUrl from '../fixtures/generated/gltf/textures/checker.png?url'
import missingGltfUrl from '../fixtures/generated/missing-dependency/model.gltf?url'
import objMtlUrl from '../fixtures/generated/obj/materials/model.mtl?url'
import objModelUrl from '../fixtures/generated/obj/model.obj?url'
import objTextureUrl from '../fixtures/generated/obj/textures/checker.png?url'
import triangleGlbUrl from '../fixtures/generated/triangle.glb?url'

import { disposeCollectedModelResources } from '@/editor/ResourceRegistry'
import {
  createResourceBundle,
  type ObjectUrlPort,
  type ResourceAttempt,
} from '@/services/import/ResourceBundle'
import {
  ModelImportService,
  type ImportContext,
} from '@/services/import/ModelImportService'
import type { ModelImportAdapter } from '@/services/import/adapters/ModelImportAdapter'
import type {
  BatchId,
  FileDescriptorDto,
  LoadPhase,
  LoadQueueItem,
  QueueItemId,
  ResourceBundleId,
} from '@/types/editor'

interface FixtureSource {
  readonly url: string
  readonly virtualPath: string
}

interface ImportHarness {
  readonly item: LoadQueueItem
  readonly attempt: ResourceAttempt
  readonly phases: LoadPhase[]
  readonly createdUrls: string[]
  readonly revokedUrls: string[]
  dispose(): void
}

const activeHarnesses: ImportHarness[] = []

afterEach(() => {
  for (const harness of activeHarnesses.splice(0)) {
    harness.dispose()
  }
  vi.restoreAllMocks()
})

async function fixtureFile(source: FixtureSource): Promise<File> {
  const response = await fetch(source.url)
  const bytes = await response.arrayBuffer()
  const fileName = source.virtualPath.split('/').at(-1)!
  const file = new File([bytes], fileName)
  Object.defineProperty(file, 'webkitRelativePath', {
    configurable: true,
    value: source.virtualPath,
  })
  return file
}

async function createHarness(
  sources: readonly FixtureSource[],
  mainPath: string,
): Promise<ImportHarness> {
  const files = await Promise.all(sources.map(fixtureFile))
  return createHarnessFromFiles(files, mainPath)
}

function createHarnessFromFiles(
  files: readonly File[],
  mainPath: string,
): ImportHarness {
  const createdUrls: string[] = []
  const revokedUrls: string[] = []
  const objectUrls: ObjectUrlPort = {
    createObjectURL(blob) {
      const url = URL.createObjectURL(blob)
      createdUrls.push(url)
      return url
    },
    revokeObjectURL(url) {
      revokedUrls.push(url)
      URL.revokeObjectURL(url)
    },
  }
  const bundle = createResourceBundle({
    batchId: 'batch-fixture' as BatchId,
    bundleId: `bundle-${mainPath}` as ResourceBundleId,
    files,
    objectUrls,
  })
  const mainFile = bundle
    .listMainFiles()
    .find((candidate) => candidate.normalizedPath === mainPath)
  if (mainFile === undefined) {
    throw new Error(`Missing main file ${mainPath}`)
  }
  const phases: LoadPhase[] = []
  const item = queueItem(mainFile)
  const attempt = bundle.createAttempt(mainFile)
  const harness: ImportHarness = {
    item,
    attempt,
    phases,
    createdUrls,
    revokedUrls,
    dispose() {
      attempt.dispose()
      bundle.release()
    },
  }
  activeHarnesses.push(harness)
  return harness
}

async function corruptedEmbeddedImageGlb(): Promise<File> {
  const response = await fetch(triangleGlbUrl)
  const bytes = new Uint8Array(await response.arrayBuffer())
  const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10]
  const signatureIndex = bytes.findIndex((value, start) =>
    pngSignature.every(
      (expected, offset) => bytes[start + offset] === expected,
    ),
  )
  if (signatureIndex === -1) {
    throw new Error('The GLB fixture does not contain an embedded PNG.')
  }
  bytes[signatureIndex] = 0

  const file = new File([bytes], 'embedded-image-failure.glb')
  Object.defineProperty(file, 'webkitRelativePath', {
    configurable: true,
    value: 'embedded-image-failure.glb',
  })
  return file
}

function glbDocument(json: object): ArrayBuffer {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json))
  const paddedJsonLength = Math.ceil(jsonBytes.length / 4) * 4
  const buffer = new ArrayBuffer(12 + 8 + paddedJsonLength)
  const view = new DataView(buffer)
  view.setUint32(0, 0x46546c67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, buffer.byteLength, true)
  view.setUint32(12, paddedJsonLength, true)
  view.setUint32(16, 0x4e4f534a, true)
  const chunk = new Uint8Array(buffer, 20, paddedJsonLength)
  chunk.fill(0x20)
  chunk.set(jsonBytes)
  return buffer
}

function queueItem(mainFile: FileDescriptorDto): LoadQueueItem {
  return {
    queueItemId: `queue-${mainFile.normalizedPath}` as QueueItemId,
    batchId: 'batch-fixture' as BatchId,
    bundleId:
      `bundle-${mainFile.normalizedPath}` as ResourceBundleId,
    mainFile,
    format: mainFile.extension as LoadQueueItem['format'],
    stableOrder: 0,
    attempt: 0,
    status: 'loading',
    phase: 'reading',
    progress: null,
    warnings: [],
    error: null,
  }
}

function context(phases: LoadPhase[]): ImportContext {
  return {
    workspaceGeneration: 1,
    operationId: 'import-fixture',
    reportPhase: (phase) => phases.push(phase),
    reportProgress: () => undefined,
  }
}

function validExpectations(
  imported: Awaited<ReturnType<ModelImportService['import']>>,
  expectedRootName = '',
  expectedNodeCount = 2,
): void {
  expect(imported.root.name).toBe(expectedRootName)
  expect(imported.root.getObjectByName('Triangle')).toBeDefined()
  expect(imported.statistics).toEqual({
    nodeCount: expectedNodeCount,
    meshCount: 1,
    triangleCount: 1,
    pointCount: 0,
    materialCount: 1,
    textureCount: 1,
    animationCount: 0,
  })
  expect(imported.resources.geometries).toHaveLength(1)
  expect(imported.resources.materials).toHaveLength(1)
  expect(imported.resources.textures).toHaveLength(1)
  const texture = [...imported.resources.textures][0]!
  expect(texture.image).toMatchObject({ width: 2, height: 2 })
}

function installNetworkProbe(): {
  readonly requested: string[]
  restore(): void
} {
  const requested: string[] = []
  const originalFetch = globalThis.fetch
  const imageSrc = Object.getOwnPropertyDescriptor(
    HTMLImageElement.prototype,
    'src',
  )!
  const originalXhrOpen = XMLHttpRequest.prototype.open
  const record = (value: string): void => {
    requested.push(value)
    if (/^https?:/iu.test(value)) {
      throw new Error(`Unexpected external request: ${value}`)
    }
  }

  globalThis.fetch = async (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    record(url)
    return originalFetch(input, init)
  }
  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    configurable: true,
    enumerable: imageSrc.enumerable,
    get: imageSrc.get,
    set(value: string) {
      record(String(value))
      imageSrc.set!.call(this, value)
    },
  })
  XMLHttpRequest.prototype.open = function open(
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ): void {
    record(String(url))
    Reflect.apply(originalXhrOpen, this, [method, url, ...rest])
  } as typeof XMLHttpRequest.prototype.open

  return {
    requested,
    restore() {
      globalThis.fetch = originalFetch
      Object.defineProperty(HTMLImageElement.prototype, 'src', imageSrc)
      XMLHttpRequest.prototype.open = originalXhrOpen
    },
  }
}

describe('ModelImportService production adapters', () => {
  it('loads glTF dependencies whose literal file names contain # and % escapes', async () => {
    const modelResponse = await fetch(gltfModelUrl)
    const modelText = (await modelResponse.text())
      .replace('mesh.bin', 'mesh%231.bin')
      .replace('textures/checker.png', 'textures/checker%2520image.png')
    const files = await Promise.all([
      fixtureFile({ url: gltfMeshUrl, virtualPath: 'mesh#1.bin' }),
      fixtureFile({
        url: gltfTextureUrl,
        virtualPath: 'textures/checker%20image.png',
      }),
    ])
    const harness = createHarnessFromFiles(
      [new File([modelText], 'model.gltf'), ...files],
      'model.gltf',
    )
    const imported = await new ModelImportService().import(
      harness.item,
      harness.attempt,
      context(harness.phases),
    )

    validExpectations(imported)
    expect(harness.createdUrls).toHaveLength(2)
    disposeCollectedModelResources(imported.resources)
  })

  it('retains a swallowed dependency error arriving after parse returns and disposes the incomplete model', async () => {
    const harness = await createHarness([
      { url: gltfModelUrl, virtualPath: 'model.gltf' },
    ], 'model.gltf')
    const geometry = new THREE.BufferGeometry()
    const material = new THREE.MeshBasicMaterial()
    const root = new THREE.Mesh(geometry, material)
    const disposeGeometry = vi.spyOn(geometry, 'dispose')
    const disposeMaterial = vi.spyOn(material, 'dispose')
    const service = new ModelImportService({
      adapters: [{
        formats: ['gltf'],
        async parse({ manager }) {
          manager.itemStart('delayed-texture')
          setTimeout(() => {
            try {
              manager.resolveURL('late/checker.png')
            } catch {
              // Model loaders may swallow texture errors and retain the root.
            } finally {
              manager.itemEnd('delayed-texture')
            }
          }, 10)
          return { root, animations: [], warnings: [] }
        },
      }],
    })
    await expect(service.import(harness.item, harness.attempt, context(harness.phases)))
      .rejects.toMatchObject({ code: 'MISSING_DEPENDENCY', resourcePath: 'late/checker.png' })
    expect(disposeGeometry).toHaveBeenCalledTimes(1)
    expect(disposeMaterial).toHaveBeenCalledTimes(1)
  })

  it('loads the self-contained GLB fixture', async () => {
    const harness = await createHarness(
      [{ url: triangleGlbUrl, virtualPath: 'triangle.glb' }],
      'triangle.glb',
    )
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL')
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL')
    const visibleCreateObjectUrl = URL.createObjectURL

    const imported = await new ModelImportService().import(
      harness.item,
      harness.attempt,
      context(harness.phases),
    )

    validExpectations(imported)
    expect(imported.source).toMatchObject({
      fileName: 'triangle.glb',
      virtualPath: 'triangle.glb',
      format: 'glb',
    })
    expect(harness.phases).toEqual([
      'reading',
      'resolving-dependencies',
      'parsing',
    ])
    expect(harness.createdUrls).toEqual([])
    const loaderOwnedUrl = createObjectUrl.mock.results[0]?.value as
      | string
      | undefined
    expect(loaderOwnedUrl).toMatch(/^blob:/u)
    expect(createObjectUrl).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrl).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrl).toHaveBeenCalledWith(loaderOwnedUrl)
    expect(URL.createObjectURL).toBe(visibleCreateObjectUrl)
    disposeCollectedModelResources(imported.resources)
  })

  it.each([
    {
      label: 'external glTF',
      mainPath: 'gltf/model.gltf',
      sources: [
        { url: gltfModelUrl, virtualPath: 'gltf/model.gltf' },
        { url: gltfMeshUrl, virtualPath: 'gltf/mesh.bin' },
        {
          url: gltfTextureUrl,
          virtualPath: 'gltf/textures/checker.png',
        },
      ],
      createdUrlCount: 2,
    },
    {
      label: 'FBX',
      mainPath: 'fbx/model.fbx',
      sources: [
        { url: fbxModelUrl, virtualPath: 'fbx/model.fbx' },
        {
          url: fbxTextureUrl,
          virtualPath: 'fbx/textures/checker.png',
        },
      ],
      createdUrlCount: 1,
    },
    {
      label: 'OBJ with MTL',
      mainPath: 'obj/model.obj',
      sources: [
        { url: objModelUrl, virtualPath: 'obj/model.obj' },
        { url: objMtlUrl, virtualPath: 'obj/materials/model.mtl' },
        {
          url: objTextureUrl,
          virtualPath: 'obj/textures/checker.png',
        },
      ],
      createdUrlCount: 2,
    },
  ])(
    'loads $label dependencies through owned Blob URLs and revokes them with the attempt',
    async ({ sources, mainPath, createdUrlCount }) => {
      const harness = await createHarness(sources, mainPath)
      const probe = installNetworkProbe()
      performance.clearResourceTimings()
      try {
        const imported = await new ModelImportService().import(
          harness.item,
          harness.attempt,
          context(harness.phases),
        )

        validExpectations(imported, '', mainPath.endsWith('.fbx') ? 3 : 2)
        if (mainPath.endsWith('.fbx')) {
          expect(imported.source.units).toMatchObject({ sourceUnit: 'cm', metersPerUnit: 0.01 })
          expect(new THREE.Box3().setFromObject(imported.root).getSize(new THREE.Vector3()).toArray())
            .toEqual([0.01, 0.01, 0])
        }
        expect(harness.createdUrls).toHaveLength(createdUrlCount)
        expect(harness.revokedUrls).toEqual([])
        expect(
          probe.requested.filter((url) => /^https?:/iu.test(url)),
        ).toEqual([])
        expect(
          performance
            .getEntriesByType('resource')
            .map((entry) => entry.name)
            .filter((url) => /^https?:/iu.test(url)),
        ).toEqual([])

        harness.attempt.dispose()
        expect(harness.revokedUrls).toEqual(harness.createdUrls)
        harness.attempt.dispose()
        expect(harness.revokedUrls).toEqual(harness.createdUrls)
        disposeCollectedModelResources(imported.resources)
      } finally {
        probe.restore()
      }
    },
  )

  it('loads OBJ without MTL using a default material and a non-blocking warning', async () => {
    const harness = await createHarness(
      [{ url: objModelUrl, virtualPath: 'obj/model.obj' }],
      'obj/model.obj',
    )

    const imported = await new ModelImportService().import(
      harness.item,
      harness.attempt,
      context(harness.phases),
    )

    expect(imported.statistics).toMatchObject({
      meshCount: 1,
      materialCount: 1,
      textureCount: 0,
    })
    expect(imported.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'MISSING_MATERIAL_LIBRARY',
          resourcePath: 'materials/model.mtl',
        }),
      ]),
    )
    disposeCollectedModelResources(imported.resources)
  })

  it.each([
    {
      label: 'broken GLB',
      mainPath: 'broken.glb',
      sources: [{ url: brokenGlbUrl, virtualPath: 'broken.glb' }],
      code: 'MODEL_PARSE_FAILED',
      resourcePath: 'broken.glb',
    },
    {
      label: 'missing dependency',
      mainPath: 'missing-dependency/model.gltf',
      sources: [
        {
          url: missingGltfUrl,
          virtualPath: 'missing-dependency/model.gltf',
        },
      ],
      code: 'MISSING_DEPENDENCY',
      resourcePath: 'missing/mesh.bin',
    },
    {
      label: 'ambiguous dependency',
      mainPath: 'ambiguous-dependency/model.gltf',
      sources: [
        {
          url: ambiguousGltfUrl,
          virtualPath: 'ambiguous-dependency/model.gltf',
        },
        {
          url: ambiguousAUrl,
          virtualPath: 'ambiguous-dependency/a/mesh.bin',
        },
        {
          url: ambiguousBUrl,
          virtualPath: 'ambiguous-dependency/b/mesh.bin',
        },
      ],
      code: 'AMBIGUOUS_DEPENDENCY',
      resourcePath: 'mesh.bin',
    },
  ])(
    'reports $label as a structured import failure',
    async ({ sources, mainPath, code, resourcePath }) => {
      const harness = await createHarness(sources, mainPath)
      const visibleCreateObjectUrl = URL.createObjectURL

      await expect(
        new ModelImportService().import(
          harness.item,
          harness.attempt,
          context(harness.phases),
        ),
      ).rejects.toMatchObject({
        code,
        severity: 'blocking',
        scope: {
          kind: 'queue-item',
          queueItemId: harness.item.queueItemId,
        },
        resourcePath,
      })
      expect(URL.createObjectURL).toBe(visibleCreateObjectUrl)
    },
  )

  it('blocks remote dependencies before fetch, image, or XHR ports receive them', async () => {
    const remoteGltf = new File(
      [
        JSON.stringify({
          asset: { version: '2.0' },
          buffers: [
            {
              uri: 'https://example.invalid/mesh.bin',
              byteLength: 12,
            },
          ],
          bufferViews: [{ buffer: 0, byteLength: 12 }],
          accessors: [
            {
              bufferView: 0,
              componentType: 5126,
              count: 1,
              type: 'VEC3',
            },
          ],
          meshes: [
            { primitives: [{ attributes: { POSITION: 0 } }] },
          ],
          nodes: [{ mesh: 0 }],
          scenes: [{ nodes: [0] }],
          scene: 0,
        }),
      ],
      'remote.gltf',
    )
    Object.defineProperty(remoteGltf, 'webkitRelativePath', {
      value: 'remote/remote.gltf',
    })
    const createdUrls: string[] = []
    const bundle = createResourceBundle({
      batchId: 'batch-remote' as BatchId,
      bundleId: 'bundle-remote' as ResourceBundleId,
      files: [remoteGltf],
      objectUrls: {
        createObjectURL(blob) {
          const url = URL.createObjectURL(blob)
          createdUrls.push(url)
          return url
        },
        revokeObjectURL: (url) => URL.revokeObjectURL(url),
      },
    })
    const mainFile = bundle.listMainFiles()[0]!
    const attempt = bundle.createAttempt(mainFile)
    const probe = installNetworkProbe()
    try {
      await expect(
        new ModelImportService().import(
          queueItem(mainFile),
          attempt,
          context([]),
        ),
      ).rejects.toMatchObject({
        code: 'REMOTE_DEPENDENCY_BLOCKED',
        resourcePath: 'https://example.invalid/mesh.bin',
      })
      expect(probe.requested).toEqual([])
      expect(createdUrls).toEqual([])
    } finally {
      probe.restore()
      attempt.dispose()
      bundle.release()
    }
  })

  it('does not grant a concurrently declared foreign Blob URL the GLB loader capability', async () => {
    const validHarness = await createHarness(
      [{ url: triangleGlbUrl, virtualPath: 'triangle.glb' }],
      'triangle.glb',
    )
    const foreignUrl = URL.createObjectURL(
      new Blob([new Uint8Array(12)]),
    )
    const foreignGltf = new File(
      [
        JSON.stringify({
          asset: { version: '2.0' },
          buffers: [{ uri: foreignUrl, byteLength: 12 }],
          bufferViews: [{ buffer: 0, byteLength: 12 }],
          accessors: [
            {
              bufferView: 0,
              componentType: 5126,
              count: 1,
              type: 'VEC3',
            },
          ],
          meshes: [
            { primitives: [{ attributes: { POSITION: 0 } }] },
          ],
          nodes: [{ mesh: 0 }],
          scenes: [{ nodes: [0] }],
          scene: 0,
        }),
      ],
      'foreign.gltf',
    )
    Object.defineProperty(foreignGltf, 'webkitRelativePath', {
      value: 'foreign/foreign.gltf',
    })
    const foreignBundle = createResourceBundle({
      batchId: 'batch-foreign' as BatchId,
      bundleId: 'bundle-foreign' as ResourceBundleId,
      files: [foreignGltf],
    })
    const foreignMain = foreignBundle.listMainFiles()[0]!
    const foreignAttempt = foreignBundle.createAttempt(foreignMain)
    try {
      const [validResult, foreignResult] = await Promise.allSettled([
        new ModelImportService().import(
          validHarness.item,
          validHarness.attempt,
          context([]),
        ),
        new ModelImportService().import(
          queueItem(foreignMain),
          foreignAttempt,
          context([]),
        ),
      ])

      expect(validResult.status).toBe('fulfilled')
      if (validResult.status === 'fulfilled') {
        expect(validResult.value.statistics.textureCount).toBe(1)
        disposeCollectedModelResources(validResult.value.resources)
      }
      expect(foreignResult.status).toBe('rejected')
      if (foreignResult.status === 'rejected') {
        expect(foreignResult.reason).toMatchObject({
          code: 'REMOTE_DEPENDENCY_BLOCKED',
          resourcePath: foreignUrl,
        })
      }
    } finally {
      foreignAttempt.dispose()
      foreignBundle.release()
      URL.revokeObjectURL(foreignUrl)
    }
  })

  it.each(['gltf', 'glb'] as const)(
    'forces a declared Blob URI in $format through the attempt even when an unrelated task creates it during the capture window',
    async (format) => {
    const foreignUrl = 'blob:https://model-editor.invalid/foreign'
    const foreignBlob = new Blob([new Uint8Array(12)])
    const document = {
      asset: { version: '2.0' },
      buffers: [{ uri: foreignUrl, byteLength: 12 }],
      bufferViews: [{ buffer: 0, byteLength: 12 }],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: 1,
          type: 'VEC3',
        },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      nodes: [{ mesh: 0 }],
      scenes: [{ nodes: [0] }],
      scene: 0,
    }
    const fileName = `declared-foreign.${format}`
    const gltfFile = new File(
      [format === 'glb' ? glbDocument(document) : JSON.stringify(document)],
      fileName,
    )
    Object.defineProperty(gltfFile, 'webkitRelativePath', {
      configurable: true,
      value: fileName,
    })
    const harness = createHarnessFromFiles([gltfFile], fileName)
    const nativeCreateObjectUrl = URL.createObjectURL
    const createObjectUrl = vi
      .spyOn(URL, 'createObjectURL')
      .mockImplementation((blob) =>
        blob === foreignBlob
          ? foreignUrl
          : nativeCreateObjectUrl.call(URL, blob),
      )
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL')
    const visibleCreateObjectUrl = URL.createObjectURL
    let foreignCreated: string | undefined

    const service = new ModelImportService({
      loadingManagerFactory: () => {
        const manager = new THREE.LoadingManager()
        const resolveUrl = manager.resolveURL.bind(manager)
        manager.resolveURL = (url) => {
          if (url === foreignUrl && foreignCreated === undefined) {
            foreignCreated = URL.createObjectURL(foreignBlob)
          }
          return resolveUrl(url)
        }
        return manager
      },
    })

    await expect(
      service.import(
        harness.item,
        harness.attempt,
        context(harness.phases),
      ),
    ).rejects.toMatchObject({
      code: 'REMOTE_DEPENDENCY_BLOCKED',
      resourcePath: foreignUrl,
    })
    expect(foreignCreated).toBe(foreignUrl)
    expect(createObjectUrl).toHaveBeenCalledWith(foreignBlob)
    expect(revokeObjectUrl).not.toHaveBeenCalledWith(foreignUrl)
    expect(URL.createObjectURL).toBe(visibleCreateObjectUrl)
    },
  )

  it('revokes a consumed loader-owned Blob URL and restores global ports when embedded image decoding fails', async () => {
    const file = await corruptedEmbeddedImageGlb()
    const harness = createHarnessFromFiles(
      [file],
      'embedded-image-failure.glb',
    )
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL')
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL')
    const visibleCreateObjectUrl = URL.createObjectURL
    const visibleRevokeObjectUrl = URL.revokeObjectURL
    let manager: THREE.LoadingManager | undefined
    const service = new ModelImportService({
      loadingManagerFactory: () => {
        manager = new THREE.LoadingManager()
        return manager
      },
    })

    await expect(
      service.import(
        harness.item,
        harness.attempt,
        context(harness.phases),
      ),
    ).rejects.toMatchObject({ code: 'MODEL_PARSE_FAILED' })

    const loaderOwnedUrl = createObjectUrl.mock.results[0]?.value as
      | string
      | undefined
    expect(loaderOwnedUrl).toMatch(/^blob:/u)
    expect(revokeObjectUrl).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrl).toHaveBeenCalledWith(loaderOwnedUrl)
    expect(URL.createObjectURL).toBe(visibleCreateObjectUrl)
    expect(URL.revokeObjectURL).toBe(visibleRevokeObjectUrl)
    let restoredStateError: unknown
    try {
      manager!.resolveURL(loaderOwnedUrl!)
    } catch (error: unknown) {
      restoredStateError = error
    }
    expect(restoredStateError).toMatchObject({
      code: 'REMOTE_DEPENDENCY_BLOCKED',
      resourcePath: loaderOwnedUrl,
    })
  })

  it('disposes collected resources exactly once when unified post-processing fails', async () => {
    const failingGeometry = new THREE.BufferGeometry()
    const failingMaterial = new THREE.MeshBasicMaterial()
    const siblingGeometry = new THREE.BufferGeometry()
    const siblingMaterial = new THREE.MeshBasicMaterial()
    const disposeFailingGeometry = vi.spyOn(
      failingGeometry,
      'dispose',
    )
    const disposeFailingMaterial = vi.spyOn(
      failingMaterial,
      'dispose',
    )
    const disposeSiblingGeometry = vi.spyOn(
      siblingGeometry,
      'dispose',
    )
    const disposeSiblingMaterial = vi.spyOn(
      siblingMaterial,
      'dispose',
    )
    const root = new THREE.Group()
    root.add(
      new THREE.Mesh(failingGeometry, failingMaterial),
      new THREE.Mesh(siblingGeometry, siblingMaterial),
    )
    vi.spyOn(failingGeometry, 'getAttribute').mockImplementation(() => {
      throw new Error('statistics failed')
    })
    const adapter: ModelImportAdapter = {
      formats: ['glb'],
      parse: async () => ({
        root,
        animations: [],
        warnings: [],
      }),
    }
    const attempt: ResourceAttempt = {
      readMainAsArrayBuffer: async () => new ArrayBuffer(0),
      readMainAsText: async () => '',
      resolve: (url) => url,
      listResolutionWarnings: () => [],
      dispose: () => undefined,
    }
    const mainFile: FileDescriptorDto = {
      resourceFileId: 'resource-postprocess',
      displayName: 'postprocess.glb',
      virtualPath: 'postprocess.glb',
      normalizedPath: 'postprocess.glb',
      extension: 'glb',
      byteLength: 0,
    } as FileDescriptorDto

    await expect(
      new ModelImportService({ adapters: [adapter] }).import(
        queueItem(mainFile),
        attempt,
        context([]),
      ),
    ).rejects.toMatchObject({ code: 'MODEL_PARSE_FAILED' })
    expect(disposeFailingGeometry).toHaveBeenCalledTimes(1)
    expect(disposeFailingMaterial).toHaveBeenCalledTimes(1)
    expect(disposeSiblingGeometry).toHaveBeenCalledTimes(1)
    expect(disposeSiblingMaterial).toHaveBeenCalledTimes(1)
  })

  it('disposes the complete parsed root when late manager activity fails', async () => {
    const geometry = new THREE.BufferGeometry()
    const material = new THREE.MeshBasicMaterial()
    const disposeGeometry = vi.spyOn(geometry, 'dispose')
    const disposeMaterial = vi.spyOn(material, 'dispose')
    const adapter: ModelImportAdapter = {
      formats: ['glb'],
      async parse({ manager }) {
        manager.itemStart('blob:late-image')
        setTimeout(() => {
          manager.itemError('blob:late-image')
          manager.itemEnd('blob:late-image')
        }, 0)
        return {
          root: new THREE.Mesh(geometry, material),
          animations: [],
          warnings: [],
        }
      },
    }
    const attempt: ResourceAttempt = {
      readMainAsArrayBuffer: async () => new ArrayBuffer(0),
      readMainAsText: async () => '',
      resolve: (url) => url,
      listResolutionWarnings: () => [],
      dispose: () => undefined,
    }
    const mainFile: FileDescriptorDto = {
      resourceFileId: 'resource-late-failure',
      displayName: 'late-failure.glb',
      virtualPath: 'late-failure.glb',
      normalizedPath: 'late-failure.glb',
      extension: 'glb',
      byteLength: 0,
    } as FileDescriptorDto

    await expect(
      new ModelImportService({ adapters: [adapter] }).import(
        queueItem(mainFile),
        attempt,
        context([]),
      ),
    ).rejects.toMatchObject({ code: 'MODEL_PARSE_FAILED' })
    expect(disposeGeometry).toHaveBeenCalledTimes(1)
    expect(disposeMaterial).toHaveBeenCalledTimes(1)
  })

  it('waits for loader activity to settle before exposing an adapter failure', async () => {
    let dependencySettled = false
    const adapter: ModelImportAdapter = {
      formats: ['glb'],
      async parse({ manager }) {
        manager.itemStart('blob:pending-dependency')
        setTimeout(() => {
          dependencySettled = true
          manager.itemEnd('blob:pending-dependency')
        }, 0)
        throw new Error('adapter failed after starting a dependency')
      },
    }
    const attempt: ResourceAttempt = {
      readMainAsArrayBuffer: async () => new ArrayBuffer(0),
      readMainAsText: async () => '',
      resolve: (url) => url,
      listResolutionWarnings: () => [],
      dispose: () => undefined,
    }
    const mainFile: FileDescriptorDto = {
      resourceFileId: 'resource-pending',
      displayName: 'pending.glb',
      virtualPath: 'pending.glb',
      normalizedPath: 'pending.glb',
      extension: 'glb',
      byteLength: 0,
    } as FileDescriptorDto

    await expect(
      new ModelImportService({ adapters: [adapter] }).import(
        queueItem(mainFile),
        attempt,
        context([]),
      ),
    ).rejects.toMatchObject({ code: 'MODEL_PARSE_FAILED' })
    expect(dependencySettled).toBe(true)
  })

  it('captures deeply deferred loader activity and its late dependency failure', async () => {
    let dependencySettled = false
    const adapter: ModelImportAdapter = {
      formats: ['glb'],
      async parse({ manager }) {
        queueMicrotask(() => {
          queueMicrotask(() => {
            queueMicrotask(() => {
              manager.itemStart('blob:deeply-deferred-dependency')
              setTimeout(() => {
                dependencySettled = true
                manager.itemError('blob:deeply-deferred-dependency')
                manager.itemEnd('blob:deeply-deferred-dependency')
              }, 0)
            })
          })
        })
        return {
          root: new THREE.Group(),
          animations: [],
          warnings: [],
        }
      },
    }
    const scheduler = {
      now: () => performance.now(),
      schedule(callback: () => void, delayMs: number) {
        const handle = setTimeout(callback, delayMs)
        return () => clearTimeout(handle)
      },
    }
    const serviceOptions = {
      adapters: [adapter],
      loadingActivity: {
        scheduler,
        quietTurns: 2,
        timeoutMs: 100,
      },
    }
    const attempt: ResourceAttempt = {
      readMainAsArrayBuffer: async () => new ArrayBuffer(0),
      readMainAsText: async () => '',
      resolve: (url) => url,
      listResolutionWarnings: () => [],
      dispose: () => undefined,
    }
    const mainFile: FileDescriptorDto = {
      resourceFileId: 'resource-deeply-deferred',
      displayName: 'deeply-deferred.glb',
      virtualPath: 'deeply-deferred.glb',
      normalizedPath: 'deeply-deferred.glb',
      extension: 'glb',
      byteLength: 0,
    } as FileDescriptorDto

    const result = await new ModelImportService(serviceOptions).import(
      queueItem(mainFile),
      attempt,
      context([]),
    ).then(
      (imported) => {
        disposeCollectedModelResources(imported.resources)
        return imported
      },
      (error: unknown) => error,
    )

    expect(result).toMatchObject({
      code: 'MODEL_PARSE_FAILED',
      technicalMessage: expect.stringContaining(
        'blob:deeply-deferred-dependency',
      ),
    })
    expect(dependencySettled).toBe(true)
  })

  it('times out loader activity through an injected scheduler without hanging the import', async () => {
    const adapter: ModelImportAdapter = {
      formats: ['glb'],
      async parse({ manager }) {
        manager.itemStart('blob:never-settles')
        return {
          root: new THREE.Group(),
          animations: [],
          warnings: [],
        }
      },
    }
    const scheduler = {
      now: () => performance.now(),
      schedule(callback: () => void, delayMs: number) {
        const handle = setTimeout(callback, delayMs)
        return () => clearTimeout(handle)
      },
    }
    const serviceOptions = {
      adapters: [adapter],
      loadingActivity: {
        scheduler,
        quietTurns: 2,
        timeoutMs: 5,
      },
    }
    const attempt: ResourceAttempt = {
      readMainAsArrayBuffer: async () => new ArrayBuffer(0),
      readMainAsText: async () => '',
      resolve: (url) => url,
      listResolutionWarnings: () => [],
      dispose: () => undefined,
    }
    const mainFile: FileDescriptorDto = {
      resourceFileId: 'resource-never-settles',
      displayName: 'never-settles.glb',
      virtualPath: 'never-settles.glb',
      normalizedPath: 'never-settles.glb',
      extension: 'glb',
      byteLength: 0,
    } as FileDescriptorDto

    const result = await Promise.race([
      new ModelImportService(serviceOptions)
        .import(queueItem(mainFile), attempt, context([]))
        .then(
          (imported) => {
            disposeCollectedModelResources(imported.resources)
            return 'unexpected-success'
          },
          (error: unknown) => error,
        ),
      new Promise<string>((resolve) => {
        setTimeout(() => resolve('external-timeout'), 50)
      }),
    ])

    expect(result).toMatchObject({
      code: 'MODEL_PARSE_FAILED',
      technicalMessage: expect.stringContaining('timed out'),
    })
  })

  it('finishes an inactive manager after two cancellable quiet turns', async () => {
    const scheduledDelays: number[] = []
    let cancellations = 0
    const scheduler = {
      now: () => performance.now(),
      schedule(callback: () => void, delayMs: number) {
        scheduledDelays.push(delayMs)
        const handle = setTimeout(callback, delayMs)
        return () => {
          cancellations += 1
          clearTimeout(handle)
        }
      },
    }
    const adapter: ModelImportAdapter = {
      formats: ['glb'],
      parse: async () => ({
        root: new THREE.Group(),
        animations: [],
        warnings: [],
      }),
    }
    const service = new ModelImportService({
      adapters: [adapter],
      loadingActivity: {
        scheduler,
        quietTurns: 2,
        timeoutMs: 100,
      },
    })
    const attempt: ResourceAttempt = {
      readMainAsArrayBuffer: async () => new ArrayBuffer(0),
      readMainAsText: async () => '',
      resolve: (url) => url,
      listResolutionWarnings: () => [],
      dispose: () => undefined,
    }
    const mainFile: FileDescriptorDto = {
      resourceFileId: 'resource-inactive-manager',
      displayName: 'inactive-manager.glb',
      virtualPath: 'inactive-manager.glb',
      normalizedPath: 'inactive-manager.glb',
      extension: 'glb',
      byteLength: 0,
    } as FileDescriptorDto

    const imported = await service.import(
      queueItem(mainFile),
      attempt,
      context([]),
    )

    expect(scheduledDelays.filter((delay) => delay === 0)).toHaveLength(2)
    expect(scheduledDelays.filter((delay) => delay > 0)).toHaveLength(2)
    expect(cancellations).toBe(4)
    disposeCollectedModelResources(imported.resources)
  })

  it('rejects a queue item whose declared format does not match its main-file extension', async () => {
    const attempt: ResourceAttempt = {
      readMainAsArrayBuffer: async () => new ArrayBuffer(0),
      readMainAsText: async () => '',
      resolve: (url) => url,
      listResolutionWarnings: () => [],
      dispose: () => undefined,
    }
    const mainFile: FileDescriptorDto = {
      resourceFileId: 'resource-format-mismatch',
      displayName: 'mismatch.obj',
      virtualPath: 'mismatch.obj',
      normalizedPath: 'mismatch.obj',
      extension: 'obj',
      byteLength: 0,
    } as FileDescriptorDto
    const item = queueItem(mainFile)
    const mismatchedItem: LoadQueueItem = {
      ...item,
      format: 'glb',
    }

    await expect(
      new ModelImportService().import(
        mismatchedItem,
        attempt,
        context([]),
      ),
    ).rejects.toMatchObject({
      code: 'UNSUPPORTED_FORMAT',
      resourcePath: 'mismatch.obj',
    })
  })

  it('creates a fresh LoadingManager and installs one URL modifier per import attempt', async () => {
    const managers: THREE.LoadingManager[] = []
    const modifierCallCounts: Array<() => number> = []
    const adapter: ModelImportAdapter = {
      formats: ['glb'],
      parse: async () => ({
        root: new THREE.Group(),
        animations: [],
        warnings: [],
      }),
    }
    const service = new ModelImportService({
      adapters: [adapter],
      loadingManagerFactory: () => {
        const manager = new THREE.LoadingManager()
        managers.push(manager)
        const setUrlModifier = vi.spyOn(manager, 'setURLModifier')
        modifierCallCounts.push(
          () => setUrlModifier.mock.calls.length,
        )
        return manager
      },
    })
    const attempt: ResourceAttempt = {
      readMainAsArrayBuffer: async () => new ArrayBuffer(0),
      readMainAsText: async () => '',
      resolve: (url) => url,
      listResolutionWarnings: () => [],
      dispose: () => undefined,
    }
    const mainFile: FileDescriptorDto = {
      resourceFileId: 'resource-manager',
      displayName: 'manager.glb',
      virtualPath: 'manager.glb',
      normalizedPath: 'manager.glb',
      extension: 'glb',
      byteLength: 0,
    } as FileDescriptorDto
    const item = queueItem(mainFile)

    const first = await service.import(item, attempt, context([]))
    const second = await service.import(item, attempt, context([]))

    expect(managers).toHaveLength(2)
    expect(managers[0]).not.toBe(managers[1])
    expect(modifierCallCounts).toHaveLength(2)
    expect(modifierCallCounts.map((count) => count())).toEqual([1, 1])
    disposeCollectedModelResources(first.resources)
    disposeCollectedModelResources(second.resources)
  })

  it('attempts every Blob URL cleanup and releases the capture mutex when restoration permanently throws', async () => {
    const failingGltf = new File(
      [
        JSON.stringify({
          asset: { version: '2.0' },
          buffers: [{ uri: 'missing.bin', byteLength: 12 }],
          bufferViews: [{ buffer: 0, byteLength: 12 }],
          accessors: [
            {
              bufferView: 0,
              componentType: 5126,
              count: 1,
              type: 'VEC3',
            },
          ],
          meshes: [
            { primitives: [{ attributes: { POSITION: 0 } }] },
          ],
          nodes: [{ mesh: 0 }],
          scenes: [{ nodes: [0] }],
          scene: 0,
        }),
      ],
      'restore-failure.gltf',
    )
    Object.defineProperty(failingGltf, 'webkitRelativePath', {
      configurable: true,
      value: 'restore-failure.gltf',
    })
    const validGltf = new File(
      [
        JSON.stringify({
          asset: { version: '2.0' },
          scene: 0,
          scenes: [{}],
        }),
      ],
      'restore-recovery.gltf',
    )
    Object.defineProperty(validGltf, 'webkitRelativePath', {
      configurable: true,
      value: 'restore-recovery.gltf',
    })
    const firstHarness = createHarnessFromFiles(
      [failingGltf],
      'restore-failure.gltf',
    )
    const secondHarness = createHarnessFromFiles(
      [validGltf],
      'restore-recovery.gltf',
    )
    const createDescriptor = Object.getOwnPropertyDescriptor(
      URL,
      'createObjectURL',
    )!
    const revokeDescriptor = Object.getOwnPropertyDescriptor(
      URL,
      'revokeObjectURL',
    )!
    const originalCreateObjectUrl = URL.createObjectURL
    let visibleRevokeObjectUrl = URL.revokeObjectURL
    let revokeAssignments = 0

    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      get: () => visibleRevokeObjectUrl,
      set(value: typeof URL.revokeObjectURL) {
        revokeAssignments += 1
        if (revokeAssignments >= 2) {
          throw new Error('restore setter failed')
        }
        visibleRevokeObjectUrl = value
      },
    })

    try {
      const firstResult = await new ModelImportService()
        .import(
          firstHarness.item,
          firstHarness.attempt,
          context(firstHarness.phases),
        )
        .then(
          () => 'unexpected-success',
          (error: unknown) => error,
        )

      expect(firstResult).toMatchObject({
        code: 'MISSING_DEPENDENCY',
        resourcePath: 'missing.bin',
      })
      const cleanupFailure = (firstResult as { cause: unknown }).cause
      expect(cleanupFailure).toBeInstanceOf(AggregateError)
      expect((cleanupFailure as AggregateError).errors).toEqual([
        expect.objectContaining({
          code: 'MISSING_DEPENDENCY',
          resourcePath: 'missing.bin',
        }),
        expect.objectContaining({ message: 'restore setter failed' }),
      ])
      expect(URL.createObjectURL).toBe(originalCreateObjectUrl)

      const secondResult = await Promise.race([
        new ModelImportService()
          .import(
            secondHarness.item,
            secondHarness.attempt,
            context(secondHarness.phases),
          )
          .then(
            (imported) => {
              disposeCollectedModelResources(imported.resources)
              return 'succeeded'
            },
            () => 'rejected',
          ),
        new Promise<string>((resolve) => {
          setTimeout(() => resolve('timeout'), 100)
        }),
      ])

      expect(secondResult).toBe('rejected')
    } finally {
      Object.defineProperty(URL, 'createObjectURL', createDescriptor)
      Object.defineProperty(URL, 'revokeObjectURL', revokeDescriptor)
    }
  })
})

describe('import plugin lifetime', () => {
  it('forwards cancellation and waits for outstanding dependency jobs before plugin disposal', async () => {
    const harness = createHarnessFromFiles([new File(['fixture'], 'lifetime.glb')], 'lifetime.glb')
    const events: string[] = []
    const controller = new AbortController()
    const adapter: ModelImportAdapter = {
      formats: ['glb'],
      async parse(input) {
        expect(input.signal).toBe(controller.signal)
        input.registerCleanup?.(() => events.push('dispose'))
        input.manager.itemStart('pending-texture')
        setTimeout(() => {
          events.push('texture-finished')
          input.manager.itemEnd('pending-texture')
        }, 10)
        return { root: new THREE.Group(), animations: [], warnings: [] }
      },
    }
    const result = await new ModelImportService({ adapters: [adapter] }).import(
      harness.item, harness.attempt, { ...context([]), signal: controller.signal },
    )
    expect(events).toEqual(['texture-finished', 'dispose'])
    disposeCollectedModelResources(result.resources)
  })

  it('does not start a plugin with an already aborted signal', async () => {
    const harness = createHarnessFromFiles([new File(['fixture'], 'cancel.glb')], 'cancel.glb')
    const parse = vi.fn()
    const controller = new AbortController()
    controller.abort(new Error('already cancelled'))
    await expect(new ModelImportService({ adapters: [{ formats: ['glb'], parse }] }).import(
      harness.item, harness.attempt, { ...context([]), signal: controller.signal },
    )).rejects.toThrow('already cancelled')
    expect(parse).not.toHaveBeenCalled()
  })

  it('cleans every plugin resource while retaining the parser failure', async () => {
    const harness = createHarnessFromFiles([new File(['fixture'], 'failure.glb')], 'failure.glb')
    const disposed = vi.fn()
    const adapter: ModelImportAdapter = {
      formats: ['glb'],
      async parse(input) {
        input.registerCleanup?.(() => { throw new Error('cleanup failed') })
        input.registerCleanup?.(disposed)
        throw new Error('parser failed')
      },
    }
    await expect(new ModelImportService({ adapters: [adapter] }).import(
      harness.item, harness.attempt, context([]),
    )).rejects.toMatchObject({ technicalMessage: 'parser failed' })
    expect(disposed).toHaveBeenCalledOnce()
  })
})
