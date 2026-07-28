import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

import { MainFileReadError } from '@/services/import/importErrors'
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

function declaredResourceUris(
  data: string | ArrayBuffer,
): ReadonlySet<string> {
  return collectDeclaredUris(
    typeof data === 'string' ? parseJsonText(data) : glbJson(data),
  )
}

async function withLoaderObjectUrlProvenance<T>(
  input: AdapterInput,
  declaredUris: ReadonlySet<string>,
  action: () => Promise<T>,
): Promise<T> {
  const previousCapture = provenanceCaptureTail
  let releaseCapture!: () => void
  provenanceCaptureTail = new Promise<void>((resolve) => {
    releaseCapture = resolve
  })
  await previousCapture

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

  async parse(input: AdapterInput): Promise<AdapterResult> {
    const data = await readMain(input)
    const declaredUris = declaredResourceUris(data)
    const gltf = await withLoaderObjectUrlProvenance(
      input,
      declaredUris,
      () => new GLTFLoader(input.manager).parseAsync(data, ''),
    )

    return {
      root: gltf.scene,
      animations: [...gltf.animations],
      warnings: [],
    }
  }
}
