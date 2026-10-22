import * as THREE from 'three'
import { restoreOptimizationIdentity } from '@/services/optimization/optimizationIdentity'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

import { MainFileReadError } from '@/services/import/importErrors'
import { inspectGltfExtensions } from './gltfCapabilities'
import { configureGltfDecoders, type GltfDecoderOptions } from './gltfDecoders'
import { GltfCancellation } from './gltfCancellation'
import { disposeCollectedModelResources } from '@/editor/ResourceRegistry'
import { collectModelResources, createCollectedModelResources } from '@/utils/modelStatistics'
import { runCleanupActions } from '@/editor/cleanup'
import {
  beginLoaderObjectUrlProvenance,
  type AdapterInput,
  type AdapterResult,
  type ModelImportAdapter,
} from '@/services/import/adapters/ModelImportAdapter'

const GLB_MAGIC = 0x46546c67
const GLB_JSON_CHUNK = 0x4e4f534a
const GLB_HEADER_BYTES = 12
const GLB_CHUNK_HEADER_BYTES = 8

let provenanceCaptureTail: Promise<void> = Promise.resolve()

function collectDeclaredUris(json: unknown): ReadonlySet<string> {
  const uris = new Set<string>()
  const pending: unknown[] = [json]

  while (pending.length > 0) {
    const value = pending.pop()
    if (value === null || typeof value !== 'object') {
      continue
    }
    if (Array.isArray(value)) {
      for (let index = value.length - 1; index >= 0; index -= 1) {
        pending.push(value[index])
      }
      continue
    }
    for (const [key, child] of Object.entries(value)) {
      if (key === 'uri' && typeof child === 'string') {
        uris.add(child)
      } else {
        pending.push(child)
      }
    }
  }
  return uris
}

function parseJsonText(source: string): unknown {
  const withoutBom =
    source.charCodeAt(0) === 0xfeff ? source.slice(1) : source
  return JSON.parse(withoutBom) as unknown
}

function glbJson(buffer: ArrayBuffer): unknown {
  if (buffer.byteLength < GLB_HEADER_BYTES) {
    throw new SyntaxError('The GLB header is incomplete.')
  }

  const view = new DataView(buffer)
  if (view.getUint32(0, true) !== GLB_MAGIC) {
    throw new SyntaxError('The GLB magic header is invalid.')
  }
  const declaredLength = view.getUint32(8, true)
  if (
    declaredLength < GLB_HEADER_BYTES ||
    declaredLength > buffer.byteLength
  ) {
    throw new SyntaxError('The GLB declared length is invalid.')
  }

  let offset = GLB_HEADER_BYTES
  while (offset + GLB_CHUNK_HEADER_BYTES <= declaredLength) {
    const chunkLength = view.getUint32(offset, true)
    const chunkType = view.getUint32(offset + 4, true)
    const chunkStart = offset + GLB_CHUNK_HEADER_BYTES
    const chunkEnd = chunkStart + chunkLength
    if (chunkEnd > declaredLength) {
      throw new SyntaxError('A GLB chunk exceeds the declared length.')
    }
    if (chunkType === GLB_JSON_CHUNK) {
      const jsonText = new TextDecoder().decode(
        new Uint8Array(buffer, chunkStart, chunkLength),
      )
      let jsonEnd = jsonText.length
      while (
        jsonEnd > 0 &&
        (jsonText.charCodeAt(jsonEnd - 1) === 0 ||
          jsonText.charCodeAt(jsonEnd - 1) === 0x20)
      ) {
        jsonEnd -= 1
      }
      return parseJsonText(jsonText.slice(0, jsonEnd))
    }
    offset = chunkEnd
  }

  throw new SyntaxError('The GLB does not contain a JSON chunk.')
}

async function withLoaderObjectUrlProvenance<T>(
  input: AdapterInput,
  declaredUris: ReadonlySet<string>,
  action: () => Promise<T>,
  scope: GltfCancellation,
): Promise<T> {
  const previousCapture = provenanceCaptureTail
  let releaseCapture!: () => void
  provenanceCaptureTail = new Promise<void>((resolve) => {
    releaseCapture = resolve
  })
  try {
    await scope.run(previousCapture)
  } catch (error) {
    // Preserve ordering for another import already waiting behind this one.
    void previousCapture.then(releaseCapture)
    throw error
  }

  let originalCreateObjectUrl:
    | typeof URL.createObjectURL
    | undefined
  let originalRevokeObjectUrl:
    | typeof URL.revokeObjectURL
    | undefined
  let provenance:
    | ReturnType<typeof beginLoaderObjectUrlProvenance>
    | undefined
  let createHookAttempted = false
  let revokeHookAttempted = false
  let actionFailed = false
  let actionError: unknown
  let actionResult: T | undefined

  try {
    originalCreateObjectUrl = URL.createObjectURL
    originalRevokeObjectUrl = URL.revokeObjectURL
    provenance = beginLoaderObjectUrlProvenance(
      input.manager,
      declaredUris,
    )
    createHookAttempted = true
    URL.createObjectURL = (object: Blob | MediaSource): string => {
      const url = originalCreateObjectUrl!.call(URL, object)
      provenance!.observeCreated(url)
      return url
    }
    revokeHookAttempted = true
    URL.revokeObjectURL = (url: string): void => {
      originalRevokeObjectUrl!.call(URL, url)
      provenance!.observeRevoked(url)
    }
    actionResult = await action()
  } catch (error: unknown) {
    actionFailed = true
    actionError = error
  }

  const cleanupErrors: unknown[] = []
  const cleanup = (operation: () => void): void => {
    try {
      operation()
    } catch (error: unknown) {
      if (error instanceof AggregateError && error.errors.length > 0) {
        cleanupErrors.push(...error.errors)
      } else {
        cleanupErrors.push(error)
      }
    }
  }

  if (
    revokeHookAttempted &&
    originalRevokeObjectUrl !== undefined
  ) {
    cleanup(() => {
      URL.revokeObjectURL = originalRevokeObjectUrl!
    })
  }
  if (
    createHookAttempted &&
    originalCreateObjectUrl !== undefined
  ) {
    cleanup(() => {
      URL.createObjectURL = originalCreateObjectUrl!
    })
  }
  if (
    provenance !== undefined &&
    originalRevokeObjectUrl !== undefined
  ) {
    let unrevokedUrls: readonly string[] = []
    cleanup(() => {
      unrevokedUrls = provenance!.listUnrevokedConsumedUrls()
    })
    for (const url of unrevokedUrls) {
      cleanup(() => {
        originalRevokeObjectUrl!.call(URL, url)
      })
    }
  }
  if (provenance !== undefined) {
    cleanup(() => provenance!.dispose())
  }
  cleanup(releaseCapture)

  if (actionFailed) {
    if (cleanupErrors.length === 0) {
      throw actionError
    }
    throw new AggregateError(
      [actionError, ...cleanupErrors],
      'GLTF loading and loader cleanup both failed.',
      { cause: actionError },
    )
  }
  if (cleanupErrors.length > 0) {
    throw new AggregateError(
      cleanupErrors,
      'GLTF loader cleanup failed.',
      { cause: cleanupErrors[0] },
    )
  }
  return actionResult as T
}

/*
 * GLTFLoader materializes embedded bufferView images as temporary Blob URLs.
 * The capture above grants only those exact, loader-created capabilities to
 * this attempt's LoadingManager and restores the global port in all outcomes.
 */
async function readMain(
  input: AdapterInput,
): Promise<string | ArrayBuffer> {
  try {
    return input.item.format === 'glb'
      ? await input.attempt.readMainAsArrayBuffer()
      : await input.attempt.readMainAsText()
  } catch (error: unknown) {
    throw new MainFileReadError(error)
  }
}

export class GltfImportAdapter implements ModelImportAdapter {
  readonly formats = ['glb', 'gltf'] as const

  constructor(private readonly options: GltfDecoderOptions = {}) {}

  async parse(input: AdapterInput): Promise<AdapterResult> {
    const timeout = this.options.parseTimeoutMs
    const scope = new GltfCancellation(input.signal,
      timeout !== undefined && Number.isFinite(timeout) && timeout > 0 ? timeout : 60_000)
    const ownedCleanups: (() => void)[] = []
    const registerCleanup = input.registerCleanup ?? ((action: () => void) => ownedCleanups.push(action))
    registerCleanup(() => scope.dispose())
    scope.onAbort(() => input.manager.abort())
    try {
      scope.signal.throwIfAborted()
      const data = await scope.run(readMain(input))
      const json = typeof data === 'string' ? parseJsonText(data) : glbJson(data)
      const declaredUris = collectDeclaredUris(json)
      const capabilities = inspectGltfExtensions(json, input.item)
      const loader = new GLTFLoader(input.manager)
      await scope.run(configureGltfDecoders(loader, capabilities.used, input, this.options, registerCleanup, scope).catch((error: unknown) => {
        // Initialization may fetch the JS wrapper and WASM in parallel. If one
        // fails, cancel its sibling before the scope's deadline is disposed.
        scope.cancel(error)
        throw error
      }))
      const gltf = await withLoaderObjectUrlProvenance(
        input,
        declaredUris,
        () => scope.run(loader.parseAsync(data, ''), (late) => {
          const resources = createCollectedModelResources()
          for (const scene of late.scenes) collectModelResources(scene, resources)
          disposeCollectedModelResources(resources)
        }),
        scope,
      )
      // glTF does not define point size. Use the same 3px viewport convention
      // as native point imports without adding editor fields to user metadata.
      gltf.scene.traverse((object) => {
        const nodeIndex = gltf.parser.associations.get(object)?.nodes
        const node = nodeIndex === undefined ? undefined : gltf.parser.json.nodes?.[nodeIndex]
        // The loader's convenience copy of node.name is not authored extras.
        // Preserve a business field named "name", but don't invent one on import.
        if (node?.name !== undefined && !Object.hasOwn(node.extras ?? {}, 'name')
          && object.userData.name === node.name) delete object.userData.name
        if (!(object instanceof THREE.Points)) return
        const materials = Array.isArray(object.material) ? object.material : [object.material]
        for (const material of materials) {
          if (!(material instanceof THREE.PointsMaterial)) continue
          material.size = 3
          material.sizeAttenuation = false
        }
      })
      let root = gltf.scene as THREE.Object3D
      try {
        if (input.optimizationIdentity !== undefined) {
          root = restoreOptimizationIdentity(gltf.scene, gltf.parser.associations, input.optimizationIdentity, gltf.parser.json.nodes, gltf.animations)
        }
      } catch (error) {
        const resources = createCollectedModelResources()
        for (const scene of gltf.scenes) collectModelResources(scene, resources)
        disposeCollectedModelResources(resources)
        throw error
      }
      return {
        root,
        animations: [...gltf.animations],
        warnings: capabilities.warnings,
        gltfExtensions: [...capabilities.used],
      }
    } finally {
      runCleanupActions(ownedCleanups.reverse())
    }
  }
}
