import type {
  CollectedModelResources,
  ModelResourceLease,
} from '@/types/editor'
import type {
  BufferGeometry,
  Material,
  Skeleton,
  Texture,
} from 'three'

interface DisposableResource {
  dispose(): void
}

interface ResourceSnapshot {
  geometries: Set<BufferGeometry>
  materials: Set<Material>
  textures: Set<Texture>
  skeletons: Set<Skeleton>
}

const disposedUncommittedCollections =
  new WeakSet<CollectedModelResources>()

function runCleanupActions(actions: readonly (() => void)[]): void {
  let firstError: unknown

  for (const action of actions) {
    try {
      action()
    } catch (error: unknown) {
      firstError ??= error
    }
  }

  if (firstError !== undefined) {
    throw firstError
  }
}

function disposeAll(resources: Iterable<DisposableResource>): void {
  runCleanupActions(
    [...resources].map((resource) => () => resource.dispose()),
  )
}

function incrementReferences<T extends DisposableResource>(
  counts: Map<T, number>,
  resources: ReadonlySet<T>,
): void {
  for (const resource of resources) {
    counts.set(resource, (counts.get(resource) ?? 0) + 1)
  }
}

function releaseReferences<T extends DisposableResource>(
  counts: Map<T, number>,
  resources: ReadonlySet<T>,
): void {
  const toDispose: T[] = []

  for (const resource of resources) {
    const count = counts.get(resource)
    if (count === undefined) {
      continue
    }

    if (count > 1) {
      counts.set(resource, count - 1)
      continue
    }

    counts.delete(resource)
    toDispose.push(resource)
  }

  disposeAll(toDispose)
}

function copyResources(resources: CollectedModelResources): ResourceSnapshot {
  return {
    geometries: new Set(resources.geometries),
    materials: new Set(resources.materials),
    textures: new Set(resources.textures),
    skeletons: new Set(resources.skeletons),
  }
}

export class ResourceRegistry {
  private readonly geometryReferences = new Map<BufferGeometry, number>()
  private readonly materialReferences = new Map<Material, number>()
  private readonly textureReferences = new Map<Texture, number>()
  private readonly skeletonReferences = new Map<Skeleton, number>()
  private disposed = false

  acquire(resources: CollectedModelResources): ModelResourceLease {
    if (this.disposed) {
      throw new Error('Cannot acquire resources from a disposed registry.')
    }

    const snapshot = copyResources(resources)
    incrementReferences(this.geometryReferences, snapshot.geometries)
    incrementReferences(this.materialReferences, snapshot.materials)
    incrementReferences(this.textureReferences, snapshot.textures)
    incrementReferences(this.skeletonReferences, snapshot.skeletons)

    let released = false
    return {
      release: () => {
        if (released) {
          return
        }
        released = true
        runCleanupActions([
          () =>
            releaseReferences(
              this.geometryReferences,
              snapshot.geometries,
            ),
          () =>
            releaseReferences(
              this.materialReferences,
              snapshot.materials,
            ),
          () =>
            releaseReferences(
              this.textureReferences,
              snapshot.textures,
            ),
          () =>
            releaseReferences(
              this.skeletonReferences,
              snapshot.skeletons,
            ),
        ])
      },
    }
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true

    const resources = [
      ...this.geometryReferences.keys(),
      ...this.materialReferences.keys(),
      ...this.textureReferences.keys(),
      ...this.skeletonReferences.keys(),
    ]
    this.geometryReferences.clear()
    this.materialReferences.clear()
    this.textureReferences.clear()
    this.skeletonReferences.clear()
    disposeAll(new Set(resources))
  }
}

export function disposeCollectedModelResources(
  resources: CollectedModelResources,
): void {
  if (disposedUncommittedCollections.has(resources)) {
    return
  }
  disposedUncommittedCollections.add(resources)

  disposeAll(
    new Set<DisposableResource>([
      ...resources.geometries,
      ...resources.materials,
      ...resources.textures,
      ...resources.skeletons,
    ]),
  )
}
