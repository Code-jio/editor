import type * as THREE from 'three'

import {
  MAX_NODE_COUNT,
  MAX_TEXTURE_DIMENSION,
  MAX_TRIANGLE_COUNT,
} from '@/config/performance'
import type {
  CollectedModelResources,
  EditorWarning,
  ModelStatistics,
} from '@/types/editor'

export interface ModelAnalysis {
  readonly statistics: ModelStatistics
  readonly warnings: EditorWarning[]
  readonly resources: CollectedModelResources
}

const SUPPORTED_MATERIAL_TYPES = new Set([
  'LineBasicMaterial',
  'LineDashedMaterial',
  'MeshBasicMaterial',
  'MeshDepthMaterial',
  'MeshDistanceMaterial',
  'MeshLambertMaterial',
  'MeshMatcapMaterial',
  'MeshNormalMaterial',
  'MeshPhongMaterial',
  'MeshPhysicalMaterial',
  'MeshStandardMaterial',
  'MeshToonMaterial',
  'PointsMaterial',
  'ShadowMaterial',
  'SpriteMaterial',
])

function safeIsArray(value: unknown): value is unknown[] {
  try {
    return Array.isArray(value)
  } catch {
    return false
  }
}

export function createCollectedModelResources(): CollectedModelResources {
  return {
    geometries: new Set(),
    materials: new Set(),
    textures: new Set(),
    skeletons: new Set(),
  }
}

function isPlainContainer(value: object): boolean {
  try {
    const prototype = Object.getPrototypeOf(value)
    return (
      safeIsArray(value) ||
      prototype === Object.prototype ||
      prototype === null
    )
  } catch {
    return false
  }
}

function safeOwnKeys(value: object): readonly PropertyKey[] {
  try {
    return Reflect.ownKeys(value)
  } catch {
    return []
  }
}

function safeRead(value: object, key: PropertyKey): unknown {
  try {
    return Reflect.get(value, key)
  } catch {
    return undefined
  }
}

function collectTextures(
  material: THREE.Material,
  textures: Set<THREE.Texture>,
): void {
  const pending: unknown[] = []
  const visited = new WeakSet<object>()

  for (const key of safeOwnKeys(material)) {
    pending.push(safeRead(material, key))
  }

  while (pending.length > 0) {
    const value = pending.pop()
    if (value === null || typeof value !== 'object') {
      continue
    }
    if (safeRead(value, 'isTexture') === true) {
      textures.add(value as THREE.Texture)
      continue
    }
    if (visited.has(value) || !isPlainContainer(value)) {
      continue
    }
    visited.add(value)
    for (const key of safeOwnKeys(value)) {
      pending.push(safeRead(value, key))
    }
  }
}

function addMaterialResources(
  material: THREE.Material,
  resources: CollectedModelResources,
): void {
  resources.materials.add(material)
  collectTextures(material, resources.textures)
}

function addObjectResources(
  object: THREE.Object3D,
  resources: CollectedModelResources,
): void {
  const hasGeometry =
    safeRead(object, 'isMesh') === true ||
    safeRead(object, 'isLine') === true ||
    safeRead(object, 'isPoints') === true
  const hasMaterial =
    hasGeometry || safeRead(object, 'isSprite') === true
  const geometry = safeRead(object, 'geometry')
  if (
    hasGeometry &&
    geometry !== null &&
    typeof geometry === 'object' &&
    safeRead(geometry, 'isBufferGeometry') === true
  ) {
    resources.geometries.add(geometry as THREE.BufferGeometry)
  }

  const materialCandidates: unknown[] = []
  if (hasMaterial) {
    const materialValue = safeRead(object, 'material')
    if (safeIsArray(materialValue)) {
      for (let index = 0; index < materialValue.length; index += 1) {
        materialCandidates.push(safeRead(materialValue, index))
      }
    } else {
      materialCandidates.push(materialValue)
    }
  }
  for (const material of materialCandidates) {
    if (
      material !== null &&
      typeof material === 'object' &&
      safeRead(material, 'isMaterial') === true
    ) {
      addMaterialResources(material as THREE.Material, resources)
    }
  }

  const skeleton = safeRead(object, 'skeleton')
  if (
    safeRead(object, 'isSkinnedMesh') === true &&
    skeleton !== null &&
    typeof skeleton === 'object'
  ) {
    resources.skeletons.add(skeleton as THREE.Skeleton)
  }
}

export function collectModelResources(
  root: THREE.Object3D,
  resources = createCollectedModelResources(),
): CollectedModelResources {
  const pending: object[] = [root]
  const visited = new WeakSet<object>()

  while (pending.length > 0) {
    const object = pending.pop()!
    if (visited.has(object)) {
      continue
    }
    visited.add(object)
    addObjectResources(object as THREE.Object3D, resources)

    const children = safeRead(object, 'children')
    if (!safeIsArray(children)) {
      continue
    }
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = safeRead(children, index)
      if (child !== null && typeof child === 'object') {
        pending.push(child)
      }
    }
  }
  return resources
}

function triangleCount(geometry: THREE.BufferGeometry): number {
  const index = geometry.getIndex()
  if (index !== null) {
    return Math.floor(index.count / 3)
  }
  const position = geometry.getAttribute('position')
  return position === undefined ? 0 : Math.floor(position.count / 3)
}

function textureDimensions(texture: THREE.Texture): {
  width: number
  height: number
} | null {
  const image = safeRead(texture, 'image')
  if (image === null || typeof image !== 'object') {
    return null
  }

  const maximumPositiveDimension = (
    ...candidates: readonly unknown[]
  ): number => {
    let maximum = 0
    for (const candidate of candidates) {
      if (
        typeof candidate === 'number' &&
        Number.isFinite(candidate) &&
        candidate > maximum
      ) {
        maximum = candidate
      }
    }
    return maximum
  }
  const width = maximumPositiveDimension(
    safeRead(image, 'width'),
    safeRead(image, 'naturalWidth'),
    safeRead(image, 'videoWidth'),
  )
  const height = maximumPositiveDimension(
    safeRead(image, 'height'),
    safeRead(image, 'naturalHeight'),
    safeRead(image, 'videoHeight'),
  )
  return { width, height }
}

function performanceWarnings(
  statistics: ModelStatistics,
  resources: CollectedModelResources,
): EditorWarning[] {
  const warnings: EditorWarning[] = []

  if (statistics.nodeCount > MAX_NODE_COUNT) {
    warnings.push({
      code: 'HIGH_NODE_COUNT',
      message: `This model contains ${statistics.nodeCount} nodes.`,
    })
  }
  if (statistics.triangleCount > MAX_TRIANGLE_COUNT) {
    warnings.push({
      code: 'HIGH_TRIANGLE_COUNT',
      message: `This model contains ${statistics.triangleCount} triangles.`,
    })
  }

  for (const texture of resources.textures) {
    const dimensions = textureDimensions(texture)
    if (
      dimensions !== null &&
      Math.max(dimensions.width, dimensions.height) >
        MAX_TEXTURE_DIMENSION
    ) {
      warnings.push({
        code: 'LARGE_TEXTURE_DIMENSION',
        message: `Texture ${texture.uuid} is ${dimensions.width} × ${dimensions.height}.`,
        resourcePath: texture.uuid,
      })
    }
  }
  return warnings
}

function compatibilityWarnings(
  root: THREE.Object3D,
  resources: CollectedModelResources,
): EditorWarning[] {
  const warnings: EditorWarning[] = []
  for (const material of resources.materials) {
    if (!SUPPORTED_MATERIAL_TYPES.has(material.type)) {
      warnings.push({
        code: 'UNSUPPORTED_MATERIAL',
        message: `Material type "${material.type}" may not export faithfully.`,
        resourcePath: material.uuid,
      })
    }
  }

  const pending = [root]
  while (pending.length > 0) {
    const object = pending.pop()!
    if (
      Object.prototype.hasOwnProperty.call(
        object.userData,
        'gltfExtensions',
      )
    ) {
      warnings.push({
        code: 'UNSUPPORTED_GLTF_EXTENSION',
        message:
          'This object contains imported glTF extension metadata that may require a compatible exporter.',
        resourcePath: object.uuid,
      })
    }
    for (let index = object.children.length - 1; index >= 0; index -= 1) {
      pending.push(object.children[index]!)
    }
  }
  return warnings
}

export function analyzeModel(
  root: THREE.Object3D,
  animations: readonly THREE.AnimationClip[],
  resources = createCollectedModelResources(),
): ModelAnalysis {
  let nodeCount = 0
  let meshCount = 0
  let triangles = 0
  let points = 0
  const pending = [root]
  collectModelResources(root, resources)

  while (pending.length > 0) {
    const object = pending.pop()!
    nodeCount += 1
    const mesh = object as THREE.Mesh
    if (mesh.isMesh === true) {
      meshCount += 1
      triangles += triangleCount(mesh.geometry)
    }
    const pointCloud = object as THREE.Points
    if (pointCloud.isPoints === true) {
      points += pointCloud.geometry.getAttribute('position')?.count ?? 0
    }
    for (let index = object.children.length - 1; index >= 0; index -= 1) {
      pending.push(object.children[index]!)
    }
  }

  const statistics: ModelStatistics = {
    nodeCount,
    meshCount,
    triangleCount: triangles,
    pointCount: points,
    materialCount: resources.materials.size,
    textureCount: resources.textures.size,
    animationCount: animations.length,
  }
  return {
    statistics,
    resources,
    warnings: [
      ...performanceWarnings(statistics, resources),
      ...compatibilityWarnings(root, resources),
    ],
  }
}
