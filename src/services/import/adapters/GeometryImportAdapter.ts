import * as THREE from 'three'
import { STLLoader } from 'three/addons/loaders/STLLoader.js'
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js'

import type { AdapterInput, AdapterResult, ModelImportAdapter } from './ModelImportAdapter'
import { MainFileReadError } from '@/services/import/importErrors'
import { validatePly } from './plyValidation'

function validateGeometry(geometry: THREE.BufferGeometry): void {
  const position = geometry.getAttribute('position')
  if (position === undefined || position.count === 0 || position.itemSize !== 3) {
    throw new SyntaxError('The model contains no XYZ vertices.')
  }
  for (const attribute of Object.values(geometry.attributes)) {
    for (let index = 0; index < attribute.count; index += 1) {
      for (let component = 0; component < attribute.itemSize; component += 1) {
        if (!Number.isFinite(attribute.getComponent(index, component))) {
          throw new SyntaxError('The model contains a non-finite geometry attribute.')
        }
      }
    }
  }
}

export class GeometryImportAdapter implements ModelImportAdapter {
  readonly formats = ['stl', 'ply'] as const

  async parse(input: AdapterInput): Promise<AdapterResult> {
    let data: ArrayBuffer
    try {
      data = await input.attempt.readMainAsArrayBuffer()
    } catch (error: unknown) {
      throw new MainFileReadError(error)
    }
    input.signal?.throwIfAborted()
    const isStl = input.item.format === 'stl'
    const hasFaces = isStl || validatePly(data).hasFaces
    const geometry = isStl ? new STLLoader(input.manager).parse(data) : new PLYLoader(input.manager).parse(data)
    let material: THREE.Material | undefined
    try {
      validateGeometry(geometry)
      const vertexCount = geometry.index?.count ?? geometry.getAttribute('position').count
      if (hasFaces && vertexCount % 3 !== 0) {
        throw new SyntaxError('The model contains an incomplete triangle.')
      }
      if (hasFaces && geometry.getAttribute('normal') === undefined) geometry.computeVertexNormals()
      geometry.computeBoundingBox()
      const vertexColors = geometry.hasAttribute('color')
      let object: THREE.Mesh | THREE.Points
      if (hasFaces) {
        const alpha = 'alpha' in geometry && typeof geometry.alpha === 'number' ? geometry.alpha : 1
        material = new THREE.MeshStandardMaterial({
          color: vertexColors ? 0xffffff : 0xb8c7d9,
          vertexColors, opacity: alpha, transparent: alpha < 1,
          roughness: 0.7, metalness: 0, side: THREE.DoubleSide,
        })
        object = new THREE.Mesh(geometry, material)
      } else {
        material = new THREE.PointsMaterial({
          color: vertexColors ? 0xffffff : 0xb8c7d9,
          vertexColors, size: 3, sizeAttenuation: false,
        })
        object = new THREE.Points(geometry, material)
      }
      object.name = input.item.mainFile.displayName.replace(/\.[^.]+$/u, '')
      return { root: object, animations: [], warnings: [] }
    } catch (error) {
      material?.dispose()
      geometry.dispose()
      throw error
    }
  }
}
