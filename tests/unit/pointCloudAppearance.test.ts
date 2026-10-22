import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { installPointCloudAppearance } from '@/editor/pointCloudAppearance'

function point(material = new THREE.PointsMaterial()): THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> {
  return new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([1, 2, 3], 3)), material)
}

describe('point cloud display appearance leases', () => {
  it('supports a 10k-deep hierarchy without recursion and ignores repeated identities', () => {
    const root = new THREE.Group()
    let parent: THREE.Object3D = root
    for (let index = 0; index < 10_000; index += 1) {
      const child = new THREE.Object3D()
      parent.add(child)
      parent = child
    }
    const cloud = point()
    parent.add(cloud)
    // Defensive repeated-identity guard; no recursive Three traversal is used.
    parent.children.push(root)
    const original = cloud.material.onBeforeCompile
    const lease = installPointCloudAppearance(root, { multisampled: true })
    expect(lease.appliedCount).toBe(1)
    lease.dispose()
    expect(cloud.material.onBeforeCompile).toBe(original)
    parent.children.pop()
    cloud.geometry.dispose()
    cloud.material.dispose()
  })

  it('decorates rendering only and restores the original material on an idempotent dispose', () => {
    const root = point()
    root.userData = { assetId: 'scan-7' }
    const material = root.material
    const originalCompile = material.onBeforeCompile
    const originalKey = material.customProgramCacheKey
    const originalVersion = material.version
    const geometry = root.geometry
    const positions = geometry.getAttribute('position')
    const userData = root.userData
    const disposeMaterial = vi.spyOn(material, 'dispose')
    const disposeGeometry = vi.spyOn(geometry, 'dispose')
    const lease = installPointCloudAppearance(root, { multisampled: true })
    expect(lease.appliedCount).toBe(1)
    expect(lease.skippedCount).toBe(0)
    expect(material.onBeforeCompile).not.toBe(originalCompile)
    expect(material.customProgramCacheKey()).toContain('coverage')
    expect(material.alphaToCoverage).toBe(true)
    expect(material.transparent).toBe(false)
    expect(material.blending).toBe(THREE.NormalBlending)
    expect(material.opacity).toBe(1)
    expect(material.alphaTest).toBe(0)
    expect(root.geometry).toBe(geometry)
    expect(geometry.getAttribute('position')).toBe(positions)
    expect(root.userData).toBe(userData)
    expect(material.map).toBeNull()
    expect(material.alphaMap).toBeNull()
    expect(material.version).toBeGreaterThan(originalVersion)
    lease.dispose()
    lease.dispose()
    expect(material.onBeforeCompile).toBe(originalCompile)
    expect(material.customProgramCacheKey).toBe(originalKey)
    expect(material.alphaToCoverage).toBe(false)
    expect(disposeMaterial).not.toHaveBeenCalled()
    expect(disposeGeometry).not.toHaveBeenCalled()
    vi.restoreAllMocks()
    geometry.dispose()
    material.dispose()
  })

  it('retains transparent RGBA blending and restores an existing alpha-to-coverage value', () => {
    const material = new THREE.PointsMaterial({ transparent: true, opacity: 0.4, alphaToCoverage: true })
    const root = point(material)
    const lease = installPointCloudAppearance(root, { multisampled: true })
    expect(material.customProgramCacheKey()).toContain('blend')
    expect(material.alphaToCoverage).toBe(false)
    expect(material.transparent).toBe(true)
    expect(material.opacity).toBe(0.4)
    lease.dispose()
    expect(material.alphaToCoverage).toBe(true)
    root.geometry.dispose()
    material.dispose()
  })

  it('shares a material across multiple models without restoring it until the final lease ends', () => {
    const material = new THREE.PointsMaterial()
    const first = point(material)
    const second = point(material)
    const original = material.onBeforeCompile
    const a = installPointCloudAppearance(first, { multisampled: true })
    const patched = material.onBeforeCompile
    const b = installPointCloudAppearance(second, { multisampled: true })
    expect(b.appliedCount).toBe(1)
    expect(material.onBeforeCompile).toBe(patched)
    a.dispose()
    expect(material.onBeforeCompile).toBe(patched)
    expect(material.alphaToCoverage).toBe(true)
    b.dispose()
    expect(material.onBeforeCompile).toBe(original)
    expect(material.alphaToCoverage).toBe(false)
    first.geometry.dispose()
    second.geometry.dispose()
    material.dispose()
  })

  it('deduplicates shared materials within one root and uses a conservative mode for mixed owners', () => {
    const material = new THREE.PointsMaterial()
    const root = new THREE.Group().add(point(material), point(material))
    const msaa = installPointCloudAppearance(root, { multisampled: true })
    const fallback = installPointCloudAppearance(root, { multisampled: false })
    expect(msaa.appliedCount).toBe(1)
    expect(fallback.appliedCount).toBe(1)
    expect(material.customProgramCacheKey()).toContain('discard')
    expect(material.alphaToCoverage).toBe(false)
    fallback.dispose()
    expect(material.customProgramCacheKey()).toContain('coverage')
    expect(material.alphaToCoverage).toBe(true)
    msaa.dispose()
    for (const child of root.children) (child as THREE.Points).geometry.dispose()
    material.dispose()
  })

  it.each(['map', 'alphaMap', 'compile', 'cacheKey', 'blend', 'alphaTest', 'alphaHash', 'shader'] as const)(
    'leaves an existing %s effect intact', (kind) => {
      const material = kind === 'shader' ? new THREE.ShaderMaterial() : new THREE.PointsMaterial()
      const texture = new THREE.Texture()
      if (kind === 'map') (material as THREE.PointsMaterial).map = texture
      if (kind === 'alphaMap') (material as THREE.PointsMaterial).alphaMap = texture
      if (kind === 'compile') material.onBeforeCompile = () => undefined
      if (kind === 'cacheKey') material.customProgramCacheKey = () => 'owned-by-plugin'
      if (kind === 'blend') material.blending = THREE.AdditiveBlending
      if (kind === 'alphaTest') material.alphaTest = 0.2
      if (kind === 'alphaHash') material.alphaHash = true
      const originalCompile = material.onBeforeCompile
      const originalCache = material.customProgramCacheKey
      const version = material.version
      const root = new THREE.Points(new THREE.BufferGeometry(), material)
      const lease = installPointCloudAppearance(root, { multisampled: true })
      expect(lease.appliedCount).toBe(0)
      expect(lease.skippedCount).toBe(1)
      lease.dispose()
      expect(material.onBeforeCompile).toBe(originalCompile)
      expect(material.customProgramCacheKey).toBe(originalCache)
      expect(material.version).toBe(version)
      root.geometry.dispose()
      material.dispose()
      texture.dispose()
    },
  )

  it('does not decorate a material also used by a non-point object in the same model', () => {
    const material = new THREE.PointsMaterial()
    const cloud = point(material)
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material)
    const lease = installPointCloudAppearance(new THREE.Group().add(cloud, mesh), { multisampled: true })
    expect(lease.appliedCount).toBe(0)
    expect(lease.skippedCount).toBe(1)
    lease.dispose()
    cloud.geometry.dispose()
    mesh.geometry.dispose()
    material.dispose()
  })

  it('does not overwrite hooks changed by another plugin while a lease is active', () => {
    const root = point()
    const lease = installPointCloudAppearance(root, { multisampled: true })
    const externalCompile = (): void => undefined
    const externalCacheKey = (): string => 'new-plugin'
    root.material.onBeforeCompile = externalCompile
    root.material.customProgramCacheKey = externalCacheKey
    const second = installPointCloudAppearance(root, { multisampled: true })
    expect(second.skippedCount).toBe(1)
    second.dispose()
    lease.dispose()
    expect(root.material.onBeforeCompile).toBe(externalCompile)
    expect(root.material.customProgramCacheKey).toBe(externalCacheKey)
    root.geometry.dispose()
    root.material.dispose()
  })

  it('rolls back earlier materials and a partially decorated material if a later hook setter throws', () => {
    const first = point()
    const second = point()
    const firstCompile = first.material.onBeforeCompile
    const secondCompile = second.material.onBeforeCompile
    const secondKey = second.material.customProgramCacheKey
    Object.defineProperty(second.material, 'customProgramCacheKey', {
      configurable: true, get: () => secondKey, set: () => { throw new Error('plugin setter failed') },
    })
    expect(() => installPointCloudAppearance(new THREE.Group().add(first, second), { multisampled: true })).toThrow('plugin setter failed')
    expect(first.material.onBeforeCompile).toBe(firstCompile)
    expect(first.material.alphaToCoverage).toBe(false)
    expect(second.material.onBeforeCompile).toBe(secondCompile)
    expect(second.material.customProgramCacheKey).toBe(secondKey)
    const retry = installPointCloudAppearance(first, { multisampled: true })
    retry.dispose()
    expect(first.material.onBeforeCompile).toBe(firstCompile)
    first.geometry.dispose()
    second.geometry.dispose()
    first.material.dispose()
    second.material.dispose()
  })

  it('continues restoring other hooks and materials after one restoration setter fails', () => {
    const first = point()
    const second = point()
    const firstKey = first.material.customProgramCacheKey
    const secondCompile = second.material.onBeforeCompile
    const lease = installPointCloudAppearance(new THREE.Group().add(first, second), { multisampled: true })
    const installedCompile = first.material.onBeforeCompile
    Object.defineProperty(first.material, 'onBeforeCompile', {
      configurable: true, get: () => installedCompile, set: () => { throw new Error('restoration refused') },
    })
    expect(() => lease.dispose()).toThrow('cleanup failed')
    expect(first.material.customProgramCacheKey).toBe(firstKey)
    expect(first.material.alphaToCoverage).toBe(false)
    expect(second.material.onBeforeCompile).toBe(secondCompile)
    expect(second.material.alphaToCoverage).toBe(false)
    expect(() => lease.dispose()).not.toThrow()
    first.geometry.dispose()
    second.geometry.dispose()
    first.material.dispose()
    second.material.dispose()
  })
})
