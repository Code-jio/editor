import * as THREE from 'three'

import { userDataCodec } from '@/utils/userDataCodec'
import type { CadNodeData, CadSceneData } from './types'

/** Own every allocation until the complete scene can pass to ModelImportService. */
export function buildCadObject(scene: CadSceneData): THREE.Group {
  const geometries = new Map<number, THREE.BufferGeometry>()
  const materials = new Map<string, THREE.MeshStandardMaterial>()
  try {
    const geometryFor = (index: number): THREE.BufferGeometry => {
      const cached = geometries.get(index)
      if (cached !== undefined) return cached
      const data = scene.geometries[index]
      if (data === undefined || data.positions.length === 0 || data.positions.length % 3 !== 0 || data.indices.length === 0 || data.indices.length % 3 !== 0) {
        throw new Error('CAD decoder returned invalid triangle geometry.')
      }
      const count = data.positions.length / 3
      if (!data.positions.every(Number.isFinite) || !data.indices.every((value) => value < count)) {
        throw new Error('CAD decoder returned invalid vertex data.')
      }
      const geometry = new THREE.BufferGeometry()
      geometries.set(index, geometry)
      geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3))
      if (data.normals !== undefined) {
        if (data.normals.length !== data.positions.length || !data.normals.every(Number.isFinite)) throw new Error('CAD decoder returned invalid normals.')
        geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3))
      }
      geometry.setIndex(new THREE.BufferAttribute(data.indices, 1))
      if (data.normals === undefined) geometry.computeVertexNormals()
      return geometry
    }
    const activeNodes = new Set<CadNodeData>()
    const buildNode = (data: CadNodeData, depth = 0): THREE.Group => {
      if (depth > 256 || activeNodes.has(data)) throw new Error('CAD hierarchy is cyclic or too deep.')
      activeNodes.add(data)
      const node = new THREE.Group()
      node.name = data.name
      node.userData = userDataCodec.normalize(data.userData)
      for (const index of data.meshes) {
        const meshData = scene.meshes[index]
        if (meshData === undefined || meshData.colors.length === 0) throw new Error('CAD hierarchy refers to a missing mesh or material.')
        const geometry = geometryFor(meshData.geometry)
        const meshMaterials = meshData.colors.map((color) => {
          if (color.length !== 4 || !color.every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) throw new Error('CAD decoder returned an invalid color.')
          const key = color.join(',')
          let material = materials.get(key)
          if (material === undefined) {
            material = new THREE.MeshStandardMaterial({
              color: new THREE.Color().setRGB(color[0], color[1], color[2], THREE.SRGBColorSpace),
              opacity: color[3],
              transparent: color[3] < 1,
              side: THREE.DoubleSide,
              roughness: 0.7,
              metalness: 0,
            })
            materials.set(key, material)
          }
          return material
        })
        if (meshData.groups !== undefined && geometry.groups.length === 0) {
          for (const group of meshData.groups) {
            if (group.start < 0 || group.count <= 0 || group.start + group.count > geometry.index!.count || !meshMaterials[group.materialIndex]) throw new Error('CAD decoder returned invalid face ranges.')
            geometry.addGroup(group.start, group.count, group.materialIndex)
          }
        }
        const mesh = new THREE.Mesh(geometry, meshMaterials.length === 1 ? meshMaterials[0] : meshMaterials)
        mesh.name = meshData.name
        mesh.userData = userDataCodec.normalize(meshData.userData)
        if (meshData.matrix !== undefined) {
          if (meshData.matrix.length !== 16 || !meshData.matrix.every(Number.isFinite)) throw new Error('CAD decoder returned an invalid placement matrix.')
          mesh.matrix.fromArray(meshData.matrix)
          mesh.matrix.decompose(mesh.position, mesh.quaternion, mesh.scale)
          mesh.matrixAutoUpdate = false
        }
        node.add(mesh)
      }
      for (const child of data.children) node.add(buildNode(child, depth + 1))
      activeNodes.delete(data)
      return node
    }
    const root = buildNode(scene.root)
    if (geometries.size === 0) throw new Error('No renderable surfaces were found in the CAD model.')
    root.updateMatrixWorld(true)
    return root
  } catch (error) {
    const cleanupErrors: unknown[] = []
    for (const resource of [...geometries.values(), ...materials.values()]) {
      try { resource.dispose() } catch (cleanupError) { cleanupErrors.push(cleanupError) }
    }
    if (cleanupErrors.length > 0) throw new AggregateError([error, ...cleanupErrors], 'CAD mesh conversion and cleanup both failed.', { cause: error })
    throw error
  }
}
