import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import {
  ResourceRegistry,
  disposeCollectedModelResources,
} from '@/editor/ResourceRegistry'
import type { CollectedModelResources } from '@/types/editor'

function resources(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  texture: THREE.Texture,
  skeleton: THREE.Skeleton,
): CollectedModelResources {
  return {
    geometries: new Set([geometry]),
    materials: new Set([material]),
    textures: new Set([texture]),
    skeletons: new Set([skeleton]),
  }
}

function createDisposableResources(): {
  resources: CollectedModelResources
  disposeSpies: readonly ReturnType<typeof vi.spyOn>[]
} {
  const geometry = new THREE.BufferGeometry()
  const material = new THREE.MeshBasicMaterial()
  const texture = new THREE.Texture()
  const skeleton = new THREE.Skeleton()

  return {
    resources: resources(geometry, material, texture, skeleton),
    disposeSpies: [
      vi.spyOn(geometry, 'dispose'),
      vi.spyOn(material, 'dispose'),
      vi.spyOn(texture, 'dispose'),
      vi.spyOn(skeleton, 'dispose'),
    ],
  }
}

function captureThrown(action: () => void): unknown {
  try {
    action()
  } catch (error: unknown) {
    return error
  }
  return undefined
}

describe('ResourceRegistry', () => {
  it('reference-counts all resource kinds across model leases', () => {
    const registry = new ResourceRegistry()
    const shared = createDisposableResources()

    const firstLease = registry.acquire(shared.resources)
    const secondLease = registry.acquire(shared.resources)

    firstLease.release()
    for (const dispose of shared.disposeSpies) {
      expect(dispose).not.toHaveBeenCalled()
    }

    secondLease.release()
    for (const dispose of shared.disposeSpies) {
      expect(dispose).toHaveBeenCalledTimes(1)
    }
  })

  it('counts an object only once per model and makes lease release idempotent', () => {
    const registry = new ResourceRegistry()
    const shared = createDisposableResources()
    const lease = registry.acquire(shared.resources)

    lease.release()
    lease.release()

    for (const dispose of shared.disposeSpies) {
      expect(dispose).toHaveBeenCalledTimes(1)
    }
  })

  it('disposes still-owned resources exactly once when the registry is disposed', () => {
    const registry = new ResourceRegistry()
    const shared = createDisposableResources()
    const lease = registry.acquire(shared.resources)

    registry.dispose()
    registry.dispose()
    lease.release()

    for (const dispose of shared.disposeSpies) {
      expect(dispose).toHaveBeenCalledTimes(1)
    }
  })

  it('rejects acquisitions after disposal', () => {
    const registry = new ResourceRegistry()

    registry.dispose()

    expect(() =>
      registry.acquire(createDisposableResources().resources),
    ).toThrow('Cannot acquire resources from a disposed registry.')
  })

  it('continues releasing other resource kinds when one disposer throws', () => {
    const registry = new ResourceRegistry()
    const collected = createDisposableResources()
    const cleanupError = new Error('geometry cleanup failed')
    collected.disposeSpies[0]?.mockImplementation(() => {
      throw cleanupError
    })
    const lease = registry.acquire(collected.resources)

    expect(captureThrown(() => lease.release())).toBe(cleanupError)
    for (const dispose of collected.disposeSpies.slice(1)) {
      expect(dispose).toHaveBeenCalledTimes(1)
    }
  })

  it('clears every owned reference when several registry disposers throw', () => {
    const registry = new ResourceRegistry()
    const collected = createDisposableResources()
    const firstError = new Error('first registry cleanup failed')
    const secondError = new Error('second registry cleanup failed')
    collected.disposeSpies[0]?.mockImplementation(() => {
      throw firstError
    })
    collected.disposeSpies[1]?.mockImplementation(() => {
      throw secondError
    })
    const lease = registry.acquire(collected.resources)

    const thrown = captureThrown(() => registry.dispose())
    expect(thrown).toBeInstanceOf(AggregateError)
    expect((thrown as AggregateError).errors).toEqual([
      firstError,
      secondError,
    ])
    expect(() => registry.dispose()).not.toThrow()
    expect(() => lease.release()).not.toThrow()

    for (const dispose of collected.disposeSpies) {
      expect(dispose).toHaveBeenCalledTimes(1)
    }
  })
})

describe('disposeCollectedModelResources', () => {
  it('converges stale and failed cleanup paths without double disposal', () => {
    const uncommitted = createDisposableResources()

    disposeCollectedModelResources(uncommitted.resources)
    disposeCollectedModelResources(uncommitted.resources)

    for (const dispose of uncommitted.disposeSpies) {
      expect(dispose).toHaveBeenCalledTimes(1)
    }
  })

  it('attempts every caller-owned cleanup and remains idempotent after errors', () => {
    const uncommitted = createDisposableResources()
    const firstError = new Error('first caller cleanup failed')
    const secondError = new Error('second caller cleanup failed')
    uncommitted.disposeSpies[0]?.mockImplementation(() => {
      throw firstError
    })
    uncommitted.disposeSpies[1]?.mockImplementation(() => {
      throw secondError
    })

    const thrown = captureThrown(() =>
      disposeCollectedModelResources(uncommitted.resources),
    )
    expect(thrown).toBeInstanceOf(AggregateError)
    expect((thrown as AggregateError).errors).toEqual([
      firstError,
      secondError,
    ])
    expect(() =>
      disposeCollectedModelResources(uncommitted.resources),
    ).not.toThrow()

    for (const dispose of uncommitted.disposeSpies) {
      expect(dispose).toHaveBeenCalledTimes(1)
    }
  })
})
