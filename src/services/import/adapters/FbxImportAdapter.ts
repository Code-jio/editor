import { FBXLoader } from 'three/addons/loaders/FBXLoader.js'

import type {
  AdapterInput,
  AdapterResult,
  ModelImportAdapter,
} from '@/services/import/adapters/ModelImportAdapter'
import { MainFileReadError } from '@/services/import/importErrors'

export class FbxImportAdapter implements ModelImportAdapter {
  readonly formats = ['fbx'] as const

  async parse(input: AdapterInput): Promise<AdapterResult> {
    let buffer: ArrayBuffer
    try {
      buffer = await input.attempt.readMainAsArrayBuffer()
    } catch (error: unknown) {
      throw new MainFileReadError(error)
    }

    const root = new FBXLoader(input.manager).parse(buffer, '')
    return {
      root,
      animations: [...root.animations],
      warnings: [],
    }
  }
}
