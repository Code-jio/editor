import * as THREE from 'three'

import { MainFileReadError } from '@/services/import/importErrors'
import type { AdapterInput, AdapterResult, ModelImportAdapter } from './ModelImportAdapter'
import { MAX_POINT_CLOUD_BYTES, parsePointCloud } from './pointCloudParsing'

export class PointCloudImportAdapter implements ModelImportAdapter {
  readonly formats = ['pcd', 'xyz', 'pts'] as const

  async parse(input: AdapterInput): Promise<AdapterResult> {
    const format = input.item.format
    if (format !== 'pcd' && format !== 'xyz' && format !== 'pts') throw new Error('Unexpected point-cloud format.')
    input.signal?.throwIfAborted()
    if (input.item.mainFile.byteLength > MAX_POINT_CLOUD_BYTES) throw new RangeError('点云文件超过 256 MiB；请先分块后导入。')
    let bytes: ArrayBuffer
    try {
      bytes = await input.attempt.readMainAsArrayBuffer()
    } catch (error) {
      throw new MainFileReadError(error)
    }
    const parsed = await parsePointCloud(bytes, format, input.signal)
    let material: THREE.PointsMaterial | undefined
    try {
      input.signal?.throwIfAborted()
      material = new THREE.PointsMaterial({
        color: parsed.geometry.hasAttribute('color') ? 0xffffff : 0xd8a270,
        vertexColors: parsed.geometry.hasAttribute('color'),
        size: 3, sizeAttenuation: false,
        transparent: parsed.geometry.getAttribute('color')?.itemSize === 4,
      })
      const root = new THREE.Points(parsed.geometry, material)
      root.name = input.item.mainFile.displayName.replace(/\.[^.]+$/u, '')
      root.position.fromArray(parsed.origin)
      root.userData = { pointCloud: parsed.metadata }
      return { root, animations: [], warnings: [] }
    } catch (error) {
      parsed.geometry.dispose()
      material?.dispose()
      throw error
    }
  }
}
