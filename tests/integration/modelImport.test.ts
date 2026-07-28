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
  const files = await Promise.all(sources.map(fixtureFile))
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

function queueItem(mainFile: FileDescriptorDto): LoadQueueItem {
  return {
    queueItemId: `queue-${mainFile.normalizedPath}`,
    batchId: 'batch-fixture',
    bundleId: `bundle-${mainFile.normalizedPath}`,
    mainFile,
    format: mainFile.extension as LoadQueueItem['format'],
    stableOrder: 0,
    attempt: 0,
    status: 'loading',
    phase: 'reading',
    progress: null,
    warnings: [],
    error: null,
  } as LoadQueueItem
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
): void {
  expect(imported.root.name).toBe(expectedRootName)
  expect(imported.root.getObjectByName('Triangle')).toBeDefined()
  expect(imported.statistics).toEqual({
    nodeCount: 2,
    meshCount: 1,
    triangleCount: 1,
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
  it('loads the self-contained GLB fixture', async () => {
    const harness = await createHarness(
      [{ url: triangleGlbUrl, virtualPath: 'triangle.glb' }],
      'triangle.glb',
    )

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

        validExpectations(imported)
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
      resourcePath: 'missing.bin',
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

  it('disposes collected resources exactly once when unified post-processing fails', async () => {
    const geometry = new THREE.BufferGeometry()
    const material = new THREE.MeshBasicMaterial()
    const disposeGeometry = vi.spyOn(geometry, 'dispose')
    const disposeMaterial = vi.spyOn(material, 'dispose')
    const mesh = new THREE.Mesh(geometry, material)
    vi.spyOn(geometry, 'getAttribute').mockImplementation(() => {
      throw new Error('statistics failed')
    })
    const adapter: ModelImportAdapter = {
      formats: ['glb'],
      parse: async () => ({
        root: mesh,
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
    expect(disposeGeometry).toHaveBeenCalledTimes(1)
    expect(disposeMaterial).toHaveBeenCalledTimes(1)
  })
})
