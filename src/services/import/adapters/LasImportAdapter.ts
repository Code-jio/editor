import * as THREE from 'three'

import { MainFileReadError } from '@/services/import/importErrors'
import { userDataCodec } from '@/utils/userDataCodec'
import type { AdapterInput, AdapterResult, ModelImportAdapter } from './ModelImportAdapter'
import { decodeLas } from './las/LasWorkerClient'
import { MAX_LAS_BYTES } from './las/parseLas'
import type { LasPointData } from './las/types'

export function buildLasPoints(data: LasPointData, name: string): THREE.Points {
  const geometry = new THREE.BufferGeometry()
  let material: THREE.PointsMaterial | undefined
  try {
    const position = data.attributes.position
    if (!position || position.itemSize !== 3 || position.array.length === 0 || position.array.length % 3 !== 0) throw new SyntaxError('LAS decoder returned invalid XYZ points.')
    const count = position.array.length / 3
    for (const [key, attribute] of Object.entries(data.attributes)) {
      if (attribute.array.length !== count * attribute.itemSize || !attribute.array.every(Number.isFinite)) throw new SyntaxError('LAS decoder returned invalid point attributes.')
      geometry.setAttribute(key, new THREE.BufferAttribute(attribute.array, attribute.itemSize, attribute.normalized ?? false))
    }
    if (!data.origin.every(Number.isFinite)) throw new SyntaxError('LAS decoder returned a non-finite origin.')
    geometry.computeBoundingBox()
    material = new THREE.PointsMaterial({ color: geometry.hasAttribute('color') ? 0xffffff : 0xb8c7d9, vertexColors: geometry.hasAttribute('color'), size: 3, sizeAttenuation: false })
    const root = new THREE.Points(geometry, material)
    root.name = name.replace(/\.[^.]+$/u, '')
    root.position.fromArray(data.origin)
    root.userData = userDataCodec.normalize(data.userData)
    return root
  } catch (error) {
    material?.dispose()
    geometry.dispose()
    throw error
  }
}

export class LasImportAdapter implements ModelImportAdapter {
  readonly formats = ['las', 'laz'] as const

  async parse(input: AdapterInput): Promise<AdapterResult> {
    input.signal?.throwIfAborted()
    if (input.item.mainFile.byteLength > MAX_LAS_BYTES) throw new RangeError('LAS/LAZ files are limited to 256 MiB per import.')
    let bytes: ArrayBuffer
    try { bytes = await input.attempt.readMainAsArrayBuffer() } catch (error) { throw new MainFileReadError(error) }
    input.signal?.throwIfAborted()
    const data = await decodeLas(bytes, input)
    input.signal?.throwIfAborted()
    return { root: buildLasPoints(data, input.item.mainFile.displayName), animations: [], warnings: data.warnings }
  }
}
