import * as THREE from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js'
import { describe, expect, it, vi } from 'vitest'

import fbxSource from '../fixtures/generated/fbx/model.fbx?raw'
import { getModelDimensions, normalizeModelUnits } from '@/services/import/modelUnits'
import type { ResolveImportUnit } from '@/types/modelUnits'

describe('unit-normalized GLB round trip', () => {
  it('retains real FBX GlobalSettings when the loader collapses a single Null assembly root', async () => {
    const source = fbxSource
      .replace('Objects:  {', 'Objects:  {\n\tModel: 7000, "Model::Assembly", "Null" {\n\t\tVersion: 232\n\t}\n')
      .replace('C: "OO",2000,0', 'C: "OO",2000,7000\n\tC: "OO",7000,0')
    const manager = new THREE.LoadingManager()
    manager.addHandler(/\.png$/, new class extends THREE.TextureLoader {
      override load(): THREE.Texture<HTMLImageElement> { return new THREE.Texture<HTMLImageElement>() }
    }())
    const root = new FBXLoader(manager).parse(new TextEncoder().encode(source).buffer, '')
    expect(root.name).toBe('Assembly')
    expect(root.userData.unitScaleFactor).toBeUndefined()
    expect(root.parent?.userData.unitScaleFactor).toBe(1)
    const before = getModelDimensions(root)
    const resolver = vi.fn<ResolveImportUnit>()
    const normalized = await normalizeModelUnits(root, 'fbx', 'assembly.fbx', resolver)
    expect(normalized.units).toMatchObject({ sourceUnit: 'cm', metersPerUnit: 0.01, origin: 'file' })
    expect(resolver).not.toHaveBeenCalled()
    const after = getModelDimensions(normalized.root)
    after.forEach((dimension, axis) => expect(dimension).toBeCloseTo(before[axis]! * 0.01, 10))
    expect(root.parent).toBe(normalized.root)
    root.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return
      object.geometry.dispose()
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) material.dispose()
    })
  })

  it('keeps physical size, placement and business metadata after a millimetre mesh is exported and reimported', async () => {
    const root = new THREE.Mesh(new THREE.BoxGeometry(2000, 1000, 500), new THREE.MeshStandardMaterial())
    root.name = 'millimetre_part'
    root.position.set(3000, 0, 500)
    root.userData = { asset: { id: 'metric-42', status: 'approved' } }
    const normalized = await normalizeModelUnits(root, 'stl', 'part.stl', async () => 'mm')
    const bytes = await new GLTFExporter().parseAsync(normalized.root, { binary: true }) as ArrayBuffer
    const reloaded = await new GLTFLoader().parseAsync(bytes, '')
    const resolver = vi.fn<ResolveImportUnit>()
    const imported = await normalizeModelUnits(reloaded.scene, 'glb', 'part.glb', resolver)
    expect(resolver).not.toHaveBeenCalled()
    expect(getModelDimensions(imported.root)).toEqual([2, 1, 0.5])
    const restored = imported.root.getObjectByName(root.name)!
    expect(restored.getWorldPosition(new THREE.Vector3()).toArray()).toEqual([3, 0, 0.5])
    expect(restored.userData.asset).toEqual(root.userData.asset)
    expect(Object.hasOwn(restored.userData, 'modelUnits')).toBe(false)
    root.geometry.dispose()
    root.material.dispose()
  })

  it('exports rebound FBX root animation without animating the conversion wrapper', async () => {
    const root = new THREE.Mesh(new THREE.BoxGeometry(100, 50, 25), new THREE.MeshStandardMaterial())
    root.name = 'animated_part'
    root.userData.unitScaleFactor = 1
    root.animations = [new THREE.AnimationClip('root animation', 1, [
      new THREE.VectorKeyframeTrack('.scale', [0, 1], [1, 1, 1, 2, 2, 2]),
      new THREE.VectorKeyframeTrack('.position', [0, 1], [0, 0, 0, 100, 0, 0]),
    ])]
    const normalized = await normalizeModelUnits(root, 'fbx', 'animated.fbx')
    const bytes = await new GLTFExporter().parseAsync(normalized.root, {
      binary: true, animations: normalized.animations,
    }) as ArrayBuffer
    const reloaded = await new GLTFLoader().parseAsync(bytes, '')
    const imported = await normalizeModelUnits(reloaded.scene, 'glb', 'animated.glb')
    expect(getModelDimensions(imported.root)).toEqual([1, 0.5, 0.25])
    const mixer = new THREE.AnimationMixer(imported.root)
    mixer.clipAction(reloaded.animations[0]!).play()
    mixer.setTime(0.5)
    expect(getModelDimensions(imported.root)).toEqual([1.5, 0.75, 0.375])
    const restored = imported.root.getObjectByName(root.name)!
    expect(restored.getWorldPosition(new THREE.Vector3()).x).toBeCloseTo(0.5)
    expect(root.animations[0]!.tracks.map((track) => track.name)).toEqual(['.scale', '.position'])
    mixer.stopAllAction()
    mixer.uncacheRoot(imported.root)
    root.geometry.dispose()
    root.material.dispose()
  })
})
