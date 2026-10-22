import { MainFileReadError } from '@/services/import/importErrors'
import { cadImportCancelled, decodeCadModel } from './cad/CadWorkerClient'
import { buildCadObject } from './cad/buildCadObject'
import type { AdapterInput, AdapterResult, ModelImportAdapter } from './ModelImportAdapter'

export class CadImportAdapter implements ModelImportAdapter {
  readonly formats = ['step', 'stp', 'iges', 'igs'] as const

  async parse(input: AdapterInput): Promise<AdapterResult> {
    const format = input.item.format
    if (format !== 'step' && format !== 'stp' && format !== 'iges' && format !== 'igs') throw new Error('Unexpected CAD format.')
    let bytes: ArrayBuffer
    try {
      bytes = await input.attempt.readMainAsArrayBuffer()
    } catch (error) {
      throw new MainFileReadError(error)
    }
    if (input.signal?.aborted) throw cadImportCancelled()
    const scene = await decodeCadModel(format, input.item.mainFile.displayName, bytes, input)
    if (input.signal?.aborted) throw cadImportCancelled()
    return { root: buildCadObject(scene), animations: [], warnings: scene.warnings }
  }
}
