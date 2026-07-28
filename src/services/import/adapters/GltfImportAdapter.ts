import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

import { MainFileReadError } from '@/services/import/importErrors'
import {
  clearLoaderOwnedObjectUrls,
  registerLoaderOwnedObjectUrl,
  type AdapterInput,
  type AdapterResult,
  type ModelImportAdapter,
} from '@/services/import/adapters/ModelImportAdapter'

let provenanceCaptureTail: Promise<void> = Promise.resolve()

async function withLoaderObjectUrlProvenance<T>(
  input: AdapterInput,
  action: () => Promise<T>,
): Promise<T> {
  const previousCapture = provenanceCaptureTail
  let releaseCapture!: () => void
  provenanceCaptureTail = new Promise<void>((resolve) => {
    releaseCapture = resolve
  })
  await previousCapture

  const originalCreateObjectURL = URL.createObjectURL
  let captureInstalled = false
  try {
    URL.createObjectURL = (object: Blob | MediaSource): string => {
      const url = originalCreateObjectURL.call(URL, object)
      registerLoaderOwnedObjectUrl(input.manager, url)
      return url
    }
    captureInstalled = true
    return await action()
  } finally {
    if (captureInstalled) {
      URL.createObjectURL = originalCreateObjectURL
    }
    clearLoaderOwnedObjectUrls(input.manager)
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
    const gltf = await withLoaderObjectUrlProvenance(input, () =>
      new GLTFLoader(input.manager).parseAsync(data, ''),
    )

    return {
      root: gltf.scene,
      animations: [...gltf.animations],
      warnings: [],
    }
  }
}
