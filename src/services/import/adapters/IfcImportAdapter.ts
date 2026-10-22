import { MainFileReadError } from '@/services/import/importErrors'
import { cadImportCancelled, decodeCadModel } from './cad/CadWorkerClient'
import { buildCadObject } from './cad/buildCadObject'
import type { AdapterInput, AdapterResult, ModelImportAdapter } from './ModelImportAdapter'

export class IfcImportAdapter implements ModelImportAdapter {
  readonly formats = ['ifc'] as const

  async parse(input: AdapterInput): Promise<AdapterResult> {
    let bytes: ArrayBuffer
    try {
      bytes = await input.attempt.readMainAsArrayBuffer()
    } catch (error) {
      throw new MainFileReadError(error)
    }
    if (input.signal?.aborted) throw cadImportCancelled()
    const scene = await decodeCadModel('ifc', input.item.mainFile.displayName, bytes, input)
    if (input.signal?.aborted) throw cadImportCancelled()
    return { root: buildCadObject(scene), animations: [], warnings: scene.warnings }
  }
}
