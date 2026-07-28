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

  const originalCreateObjectURL = URL.createObjectURL
  const originalRevokeObjectURL = URL.revokeObjectURL
  const provenance = beginLoaderObjectUrlProvenance(
    input.manager,
    declaredUris,
  )
  let captureInstalled = false
  let revokeCaptureInstalled = false
  try {
    URL.createObjectURL = (object: Blob | MediaSource): string => {
      const url = originalCreateObjectURL.call(URL, object)
      provenance.observeCreated(url)
      return url
    }
    captureInstalled = true
    URL.revokeObjectURL = (url: string): void => {
      originalRevokeObjectURL.call(URL, url)
      provenance.observeRevoked(url)
    }
    revokeCaptureInstalled = true
    return await action()
  } finally {
    if (revokeCaptureInstalled) {
      URL.revokeObjectURL = originalRevokeObjectURL
    }
    if (captureInstalled) {
      URL.createObjectURL = originalCreateObjectURL
    }
    for (const url of provenance.listUnrevokedConsumedUrls()) {
      try {
        originalRevokeObjectURL.call(URL, url)
      } catch {
        // Revocation remains best-effort, but every consumed URL is attempted.
      }
    }
    provenance.dispose()
    releaseCapture()
  }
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
