import type * as THREE from 'three'

import type { ImportedModel, ModelResourceLease, ObjectUuid } from '@/types/editor'
import type { ObjectTransformSnapshot } from '@/editor/TransformController'
import type { ResourceRegistry } from '@/editor/ResourceRegistry'

export interface ModelVersion {
  readonly model: ImportedModel
  readonly originalTransforms: ReadonlyMap<ObjectUuid, ObjectTransformSnapshot>
}

/** Estimate retained geometry and texture storage, without claiming exact GPU allocation. */
export function estimateModelVersionBytes(model: ImportedModel): number {
  const arrays = new Set<ArrayBufferLike>()
  for (const geometry of model.resources.geometries) {
    const attributes = [geometry.index, ...Object.values(geometry.attributes), ...Object.values(geometry.morphAttributes).flat()]
    for (const attribute of attributes) {
      if (!attribute) continue
      const array = (attribute as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute
        ? (attribute as THREE.InterleavedBufferAttribute).data.array : attribute.array
      arrays.add(array.buffer)
    }
  }
  let bytes = [...arrays].reduce((sum, array) => sum + array.byteLength, 0)
  for (const texture of model.resources.textures) {
    const image = texture.image as { width?: number; height?: number } | undefined
    bytes += Math.max(0, Number(image?.width) || 0) * Math.max(0, Number(image?.height) || 0) * 4 * 4 / 3
  }
  return Math.ceil(bytes + model.statistics.nodeCount * 256)
}

interface RetainedVersion extends ModelVersion {
  id: string
  references: number
  bytes: number
  lease: ModelResourceLease
}

/** History owns IDs; this store owns the retained resource leases. Active models own separate leases. */
export class ModelVersionStore {
  private readonly versions = new Map<string, RetainedVersion>()
  private readonly roots = new WeakMap<THREE.Object3D, string>()
  private sequence = 0
  private bytes = 0

  constructor(private readonly resources: ResourceRegistry, private readonly budget = 256 * 1024 * 1024) {}

  retain(version: ModelVersion): string {
    const existingId = this.roots.get(version.model.root)
    const existing = existingId === undefined ? undefined : this.versions.get(existingId)
    if (existing) {
      existing.references += 1
      return existing.id
    }
    const bytes = estimateModelVersionBytes(version.model)
    if (this.bytes + bytes > this.budget) throw new Error('优化历史超过内存预算 (version budget)。请减少模型规模，或导出当前模型并重新加载后重试。')
    const lease = this.resources.acquire(version.model.resources)
    const id = `version-${++this.sequence}`
    this.versions.set(id, { ...version, id, references: 1, bytes, lease })
    this.roots.set(version.model.root, id)
    this.bytes += bytes
    return id
  }

  get(id: string): ModelVersion {
    const version = this.versions.get(id)
    if (!version) throw new Error(`Missing retained model version: ${id}`)
    return version
  }

  release(id: string): void {
    const version = this.versions.get(id)
    if (!version || --version.references > 0) return
    this.versions.delete(id)
    this.roots.delete(version.model.root)
    this.bytes -= version.bytes
    version.lease.release()
  }
}
