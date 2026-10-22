import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { OPTIMIZATION_ID, restoreOptimizationIdentity, tagOptimizationClone } from '@/services/optimization/optimizationIdentity'

describe('optimization identity boundary', () => {
  it('tags only clone metadata without mutating shared business userData', () => {
    const source = new THREE.Group()
    source.userData = { assetId: 'business', nested: { owner: 'user' } }
    const clone = source.clone()
    clone.userData = source.userData
    tagOptimizationClone(clone)
    expect(source.userData).toEqual({ assetId: 'business', nested: { owner: 'user' } })
    expect(clone.userData[OPTIMIZATION_ID]).toBe(clone.uuid)
  })

  it('rejects collisions rather than overwriting business data', () => {
    const root = new THREE.Group()
    root.userData = { [OPTIMIZATION_ID]: 'business' }
    expect(() => tagOptimizationClone(root)).toThrow('保留字段')
    expect(root.userData[OPTIMIZATION_ID]).toBe('business')
  })

  it('restores identities and exact encoded extras while removing only the export wrapper', () => {
    const wrapper = new THREE.Group(), root = new THREE.Group(), child = new THREE.Object3D()
    wrapper.add(root); root.add(child)
    root.position.set(1, 2, 3)
    child.userData = { name: 'loader-added', assetId: 'part' }
    const mapped = restoreOptimizationIdentity(wrapper, new Map([[root, { nodes: 0 }], [child, { nodes: 1 }]]),
      { rootUuid: 'root-id', nodes: { 0: 'root-id', 1: 'child-id' } }, [{ extras: {} }, { extras: { assetId: 'part' } }])
    expect(mapped).toBe(root)
    expect(root.parent).toBeNull()
    expect(root.position.toArray()).toEqual([1, 2, 3])
    expect(child.uuid).toBe('child-id')
    expect(child.userData).toEqual({ assetId: 'part' })
  })

  it('rejects incomplete or repeated identity before detaching the scene', () => {
    const scene = new THREE.Group(), a = new THREE.Group(), b = new THREE.Group()
    scene.add(a, b)
    expect(() => restoreOptimizationIdentity(scene, new Map([[a, { nodes: 0 }], [b, { nodes: 1 }]]),
      { rootUuid: 'same', nodes: { 0: 'same', 1: 'same' } })).toThrow('重复')
    expect(scene.children).toHaveLength(2)
  })
})
