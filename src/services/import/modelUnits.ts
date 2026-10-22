import * as THREE from 'three'

import type { ModelFormat } from '@/services/import/importCapabilities'
import { OperationCancelled } from '@/services/import/ModelLoadQueue'
import type {
  ImportUnitRequest,
  ModelUnitInfo,
  ResolveImportUnit,
  SourceUnit,
} from '@/types/modelUnits'

export const METERS_PER_UNIT: Readonly<Record<SourceUnit, number>> = Object.freeze({
  um: 0.000001,
  mm: 0.001,
  cm: 0.01,
  m: 1,
  km: 1000,
  in: 0.0254,
  ft: 0.3048,
})

const METER_FORMATS: ReadonlySet<ModelFormat> = new Set([
  'glb', 'gltf', 'step', 'stp', 'iges', 'igs', 'ifc',
])

interface BoundedObject extends THREE.Object3D {
  geometry?: THREE.BufferGeometry
  boundingBox?: THREE.Box3 | null
  computeBoundingBox?: () => void
  isSkinnedMesh?: boolean
  morphTargetInfluences?: number[]
  getVertexPosition?: (index: number, target: THREE.Vector3) => THREE.Vector3
}

/** Read current world bounds without recursively traversing deep scene trees. */
export function getModelDimensions(root: THREE.Object3D): readonly [number, number, number] {
  const parents: THREE.Object3D[] = []
  const ancestors = new Set<THREE.Object3D>([root])
  for (let parent = root.parent; parent !== null; parent = parent.parent) {
    if (ancestors.has(parent)) throw new TypeError('Model graph contains a cycle or repeated object identity.')
    ancestors.add(parent)
    parents.push(parent)
  }
  for (let index = parents.length - 1; index >= 0; index--) parents[index]!.updateWorldMatrix(false, false)

  const bounds = new THREE.Box3()
  const transformed = new THREE.Box3()
  const pending: BoundedObject[] = [root]
  const objects: BoundedObject[] = []
  const visited = new Set<THREE.Object3D>()
  while (pending.length > 0) {
    const object = pending.pop()!
    if (visited.has(object)) throw new TypeError('Model graph contains a cycle or repeated object identity.')
    visited.add(object)
    object.updateWorldMatrix(false, false)
    if (!object.matrixWorld.elements.every(Number.isFinite)) throw new RangeError('Model dimensions contain non-finite coordinates.')
    objects.push(object)
    for (const child of object.children) pending.push(child)
  }

  // Update all bone matrices before evaluating skinned bounds.
  const vertex = new THREE.Vector3()
  for (const object of objects) {
    if (object.boundingBox !== undefined) {
      if (object.boundingBox === null || object.isSkinnedMesh) object.computeBoundingBox?.()
      if (object.boundingBox !== null && object.boundingBox !== undefined) {
        bounds.union(transformed.copy(object.boundingBox).applyMatrix4(object.matrixWorld))
      }
    } else if (object.geometry !== undefined) {
      const geometry = object.geometry
      if (geometry.morphAttributes.position?.length && object.getVertexPosition && object.morphTargetInfluences) {
        // Static geometry boxes cover all morph targets, not the current pose.
        transformed.makeEmpty()
        const position = geometry.getAttribute('position')
        for (let index = 0; index < (position?.count ?? 0); index++) {
          transformed.expandByPoint(object.getVertexPosition(index, vertex))
        }
        bounds.union(transformed.applyMatrix4(object.matrixWorld))
        continue
      }
      if (object.geometry.boundingBox === null) object.geometry.computeBoundingBox()
      if (object.geometry.boundingBox !== null) {
        bounds.union(transformed.copy(object.geometry.boundingBox).applyMatrix4(object.matrixWorld))
      }
    }
  }
  const size = bounds.getSize(new THREE.Vector3())
  if (![size.x, size.y, size.z].every(Number.isFinite)) throw new RangeError('Model dimensions contain non-finite coordinates.')
  return [size.x, size.y, size.z]
}

function cancelIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new OperationCancelled()
}

function fbxUnitScaleFactor(root: THREE.Object3D): unknown {
  const hierarchy: THREE.Object3D[] = []
  const visited = new Set<THREE.Object3D>()
  for (let object: THREE.Object3D | null = root; object !== null; object = object.parent) {
    if (visited.has(object)) throw new TypeError('Model graph contains a cycle or repeated object identity.')
    visited.add(object)
    hierarchy.push(object)
  }
  // FBXLoader collapses a sole child Group but retains its original parent.
  // GlobalSettings live on that parent and take precedence over identically
  // named custom node properties. A present but invalid global value must not
  // silently fall back to a node property and invent a source unit.
  for (let index = hierarchy.length - 1; index >= 0; index--) {
    const data = hierarchy[index]!.userData
    if (Object.hasOwn(data, 'unitScaleFactor')) return data.unitScaleFactor
  }
  return undefined
}

function fileUnits(root: THREE.Object3D, format: ModelFormat): ModelUnitInfo | undefined {
  if (METER_FORMATS.has(format)) {
    // CAD/IFC adapters already normalize their output to metres.
    if (format !== 'glb' && format !== 'gltf') {
      return {
        sourceUnit: 'file', metersPerUnit: 1, origin: 'file', workspaceUnit: 'm',
        note: '几何已由解码器按文件单位转换为米，未再次缩放。',
      }
    }
    return { sourceUnit: 'm', metersPerUnit: 1, origin: 'file', workspaceUnit: 'm' }
  }
  if (format !== 'fbx') return undefined

  // FBX UnitScaleFactor expresses centimetres per source coordinate unit.
  const factor = fbxUnitScaleFactor(root)
  if (typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0) return undefined
  const metersPerUnit = factor * 0.01
  if (!Number.isFinite(metersPerUnit) || metersPerUnit <= 0) return undefined
  const sourceUnit = Object.entries(METERS_PER_UNIT).find(([, value]) =>
    Math.abs(value - metersPerUnit) <= value * 1e-10,
  )?.[0] ?? 'custom'
  return { sourceUnit, metersPerUnit, origin: 'file', workspaceUnit: 'm' }
}

async function requestUnit(
  request: ImportUnitRequest,
  resolver: ResolveImportUnit,
  signal?: AbortSignal,
): Promise<SourceUnit> {
  cancelIfAborted(signal)
  const unit = await new Promise<SourceUnit | null>((resolve, reject) => {
    let settled = false
    const finish = (callback: () => void): void => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', abort)
      callback()
    }
    const abort = (): void => finish(() => reject(new OperationCancelled()))
    signal?.addEventListener('abort', abort, { once: true })
    // Converting the call to a promise also observes synchronous resolver errors.
    Promise.resolve().then(() => {
      cancelIfAborted(signal)
      return resolver(request, signal)
    }).then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error)),
    )
  })
  cancelIfAborted(signal)
  if (unit === null) throw new OperationCancelled('Model unit selection was cancelled.')
  if (!Object.hasOwn(METERS_PER_UNIT, unit)) {
    throw new TypeError(`Unsupported model source unit: ${String(unit)}`)
  }
  return unit
}

export interface NormalizedModelUnits {
  readonly root: THREE.Object3D
  readonly units: ModelUnitInfo
  readonly animations?: THREE.AnimationClip[]
}

function rebindRootAnimations(root: THREE.Object3D): THREE.AnimationClip[] {
  return root.animations.map((clip) => {
    if (!clip.tracks.some((track) => track.name.startsWith('.'))) return clip
    const rebound = clip.clone()
    for (const track of rebound.tracks) {
      if (track.name.startsWith('.')) track.name = `${root.uuid}${track.name}`
    }
    return rebound
  })
}

/**
 * Normalize scene coordinates to metres without rewriting geometry, business
 * userData, or animated transforms. The caller retains resource ownership on
 * cancellation and must dispose the parsed model if this operation rejects.
 */
export async function normalizeModelUnits(
  root: THREE.Object3D,
  format: ModelFormat,
  fileName: string,
  resolver?: ResolveImportUnit,
  signal?: AbortSignal,
  batchId?: string,
): Promise<NormalizedModelUnits> {
  cancelIfAborted(signal)
  let units = fileUnits(root, format)
  if (units === undefined) {
    if (resolver === undefined) {
      units = { sourceUnit: 'm', metersPerUnit: 1, origin: 'assumed', workspaceUnit: 'm' }
    } else {
      const sourceUnit = await requestUnit({
        fileName,
        format,
        dimensions: getModelDimensions(root),
        ...(batchId === undefined ? {} : { batchId }),
      }, resolver, signal)
      units = {
        sourceUnit,
        metersPerUnit: METERS_PER_UNIT[sourceUnit],
        origin: 'user',
        workspaceUnit: 'm',
      }
    }
  }
  cancelIfAborted(signal)
  if (units.metersPerUnit === 1) return { root, units }

  const converted = new THREE.Group()
  // Do not copy root.name: animation name binding must still reach the original
  // root, rather than overwrite this conversion transform on the new parent.
  converted.scale.setScalar(units.metersPerUnit)
  const animations = rebindRootAnimations(root)
  converted.animations = animations
  converted.add(root)
  return { root: converted, units, ...(animations.length === 0 ? {} : { animations }) }
}
