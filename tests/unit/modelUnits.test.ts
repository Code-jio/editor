import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import type { ModelFormat } from '@/services/import/importCapabilities'
import { OperationCancelled } from '@/services/import/ModelLoadQueue'
import {
  getModelDimensions,
  METERS_PER_UNIT,
  normalizeModelUnits,
} from '@/services/import/modelUnits'
import type { ResolveImportUnit, SourceUnit } from '@/types/modelUnits'

function model(): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2000, 1000, 500), new THREE.MeshBasicMaterial())
  mesh.name = 'part'
  mesh.userData = { asset: { id: 'part-42' }, units: 'business-data-is-not-a-unit-declaration' }
  return mesh
}

describe('model unit normalization', () => {
  it.each(['glb', 'gltf'] as const)('trusts %s metres without interpreting business userData', async (format) => {
    const root = model()
    root.userData.unitScaleFactor = 0.1
    const resolver = vi.fn<ResolveImportUnit>()
    const result = await normalizeModelUnits(root, format, `part.${format}`, resolver)
    expect(result.root).toBe(root)
    expect(result.units).toEqual({ sourceUnit: 'm', metersPerUnit: 1, origin: 'file', workspaceUnit: 'm' })
    expect(resolver).not.toHaveBeenCalled()
    expect(getModelDimensions(result.root)).toEqual([2000, 1000, 500])
  })

  it.each(['step', 'stp', 'iges', 'igs', 'ifc'] as const)('does not scale already-converted %s geometry twice', async (format) => {
    const root = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 0.5))
    const resolver = vi.fn<ResolveImportUnit>()
    const result = await normalizeModelUnits(root, format, `part.${format}`, resolver)
    expect(result.root).toBe(root)
    expect(result.units).toMatchObject({ sourceUnit: 'file', metersPerUnit: 1, origin: 'file', workspaceUnit: 'm' })
    expect(result.units.note).toContain('解码器')
    expect(resolver).not.toHaveBeenCalled()
    expect(getModelDimensions(result.root)).toEqual([2, 1, 0.5])
  })

  it.each(['obj', 'stl', 'ply', 'pcd', 'xyz', 'pts', 'las', 'laz'] as const)('requests unknown %s units with raw bounds and batch identity', async (format) => {
    const root = model()
    const businessData = root.userData
    const resolver = vi.fn<ResolveImportUnit>().mockResolvedValue('mm')
    const result = await normalizeModelUnits(root, format, `part.${format}`, resolver, undefined, 'batch-7')
    expect(resolver).toHaveBeenCalledExactlyOnceWith({
      fileName: `part.${format}`, format, dimensions: [2000, 1000, 500], batchId: 'batch-7',
    }, undefined)
    expect(result.units).toEqual({ sourceUnit: 'mm', metersPerUnit: 0.001, origin: 'user', workspaceUnit: 'm' })
    expect(getModelDimensions(result.root)).toEqual([2, 1, 0.5])
    expect(result.root.children).toEqual([root])
    expect(result.root.userData).toEqual({})
    expect(root.userData).toBe(businessData)
    expect(root.scale.toArray()).toEqual([1, 1, 1])
  })

  it.each(Object.entries(METERS_PER_UNIT) as [SourceUnit, number][])('supports %s as %s metres per unit', async (sourceUnit, factor) => {
    const root = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1))
    const result = await normalizeModelUnits(root, 'stl', 'part.stl', async () => sourceUnit)
    expect(getModelDimensions(result.root)).toEqual([factor, factor, factor])
    expect(result.units.metersPerUnit).toBe(factor)
    if (factor === 1) expect(result.root).toBe(root)
  })

  it('retains legacy programmatic imports with an explicit assumed-metres result', async () => {
    const root = model()
    const result = await normalizeModelUnits(root, 'obj', 'part.obj')
    expect(result.root).toBe(root)
    expect(result.units).toEqual({ sourceUnit: 'm', metersPerUnit: 1, origin: 'assumed', workspaceUnit: 'm' })
  })

  it('scales point-cloud origins as well as local positions without altering attributes', async () => {
    const positions = new Float32Array([0, 0, 0, 2000, 1000, 500])
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3))
    const cloud = new THREE.Points(geometry, new THREE.PointsMaterial())
    cloud.position.set(600000, 5000000, 100)
    cloud.userData = { pointCloud: { sourceOrigin: [600000, 5000000, 100] } }
    const result = await normalizeModelUnits(cloud, 'las', 'survey.las', async () => 'mm')
    expect(getModelDimensions(result.root)).toEqual([2, 1, 0.5])
    expect(cloud.getWorldPosition(new THREE.Vector3()).toArray()).toEqual([600, 5000, 0.1])
    expect(cloud.position.toArray()).toEqual([600000, 5000000, 100])
    expect(geometry.getAttribute('position').array).toBe(positions)
    expect(cloud.userData.pointCloud.sourceOrigin).toEqual([600000, 5000000, 100])
  })

  it.each([[1, 'cm', 0.01], [100, 'm', 1], [0.1, 'mm', 0.001], [2.54, 'in', 0.0254], [30.48, 'ft', 0.3048], [7, 'custom', 0.07]] as const)(
    'interprets FBX unitScaleFactor=%s as %s', async (factor, unit, expectedScale) => {
      const root = model()
      root.userData.unitScaleFactor = factor
      const resolver = vi.fn<ResolveImportUnit>()
      const result = await normalizeModelUnits(root, 'fbx', 'part.fbx', resolver)
      expect(result.units).toMatchObject({ sourceUnit: unit, origin: 'file', workspaceUnit: 'm' })
      expect(result.units.metersPerUnit).toBeCloseTo(expectedScale, 12)
      expect(getModelDimensions(result.root)[0]).toBeCloseTo(2000 * expectedScale)
      expect(resolver).not.toHaveBeenCalled()
    },
  )

  it.each([undefined, null, '1', 0, -1, NaN, Infinity, Number.MIN_VALUE])('asks instead of guessing an invalid FBX factor %s', async (factor) => {
    const root = model()
    root.userData.unitScaleFactor = factor
    const resolver = vi.fn<ResolveImportUnit>().mockResolvedValue('m')
    const result = await normalizeModelUnits(root, 'fbx', 'part.fbx', resolver)
    expect(resolver).toHaveBeenCalledOnce()
    expect(result.units.origin).toBe('user')
  })

  it('uses the retained FBX parent scene units when the loader returns a single assembly Group', async () => {
    const originalScene = new THREE.Group()
    originalScene.userData.unitScaleFactor = 1
    const root = new THREE.Group().add(model())
    root.name = 'Assembly'
    originalScene.add(root)
    const resolver = vi.fn<ResolveImportUnit>()
    const result = await normalizeModelUnits(root, 'fbx', 'assembly.fbx', resolver)
    expect(result.units).toMatchObject({ sourceUnit: 'cm', metersPerUnit: 0.01, origin: 'file' })
    expect(getModelDimensions(result.root)).toEqual([20, 10, 5])
    expect(resolver).not.toHaveBeenCalled()
    expect(root.userData).toEqual({})
    expect(originalScene.children).toEqual([])
  })

  it('prefers global FBX units over a custom same-name property on the returned assembly', async () => {
    const originalScene = new THREE.Group()
    originalScene.userData.unitScaleFactor = 1
    const root = model()
    root.userData.unitScaleFactor = 100
    originalScene.add(root)
    const result = await normalizeModelUnits(root, 'fbx', 'assembly.fbx')
    expect(result.units).toMatchObject({ sourceUnit: 'cm', metersPerUnit: 0.01, origin: 'file' })
    expect(root.userData.unitScaleFactor).toBe(100)
  })

  it('asks for units when retained global FBX units are invalid despite a valid custom node property', async () => {
    const originalScene = new THREE.Group()
    originalScene.userData.unitScaleFactor = NaN
    const root = model()
    root.userData.unitScaleFactor = 100
    originalScene.add(root)
    const resolver = vi.fn<ResolveImportUnit>().mockResolvedValue('mm')
    const result = await normalizeModelUnits(root, 'fbx', 'assembly.fbx', resolver)
    expect(resolver).toHaveBeenCalledOnce()
    expect(result.units).toMatchObject({ sourceUnit: 'mm', metersPerUnit: 0.001, origin: 'user' })
  })

  it('rejects cycles in retained FBX parents before trusting a unit declaration', async () => {
    const originalScene = new THREE.Group()
    originalScene.userData.unitScaleFactor = 1
    const root = new THREE.Group()
    originalScene.add(root)
    originalScene.parent = root
    await expect(normalizeModelUnits(root, 'fbx', 'cycle.fbx')).rejects.toThrow('cycle or repeated object identity')
  })

  it.each(['part.scale', '.scale'])('protects the conversion from FBX root animation %s', async (trackName) => {
    const root = model()
    root.userData.unitScaleFactor = 1
    const clip = new THREE.AnimationClip('root scale', 1, [
      new THREE.VectorKeyframeTrack(trackName, [0, 1], [1, 1, 1, 2, 2, 2]),
    ])
    root.animations = [clip]
    const result = await normalizeModelUnits(root, 'fbx', 'part.fbx')
    const mixer = new THREE.AnimationMixer(result.root)
    mixer.clipAction(result.animations![0]!).play()
    mixer.setTime(0.5)
    expect(result.root.scale.toArray()).toEqual([0.01, 0.01, 0.01])
    expect(root.scale.toArray()).toEqual([1.5, 1.5, 1.5])
    expect(getModelDimensions(result.root)).toEqual([30, 15, 7.5])
    expect(clip.tracks[0]!.name).toBe(trackName)
    if (trackName.startsWith('.')) {
      expect(result.animations![0]).not.toBe(clip)
      expect(result.animations![0]!.tracks[0]!.name).toBe(`${root.uuid}.scale`)
    }
    mixer.stopAllAction()
    mixer.uncacheRoot(result.root)
  })

  it('rebinds relative position and quaternion tracks without modifying source clips', async () => {
    const root = model()
    root.userData.unitScaleFactor = 1
    const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI)
    root.animations = [new THREE.AnimationClip('root motion', 1, [
      new THREE.VectorKeyframeTrack('.position', [0, 1], [0, 0, 0, 100, 0, 0]),
      new THREE.QuaternionKeyframeTrack('.quaternion', [0, 1], [0, 0, 0, 1, ...rotation.toArray()]),
    ])]
    const result = await normalizeModelUnits(root, 'fbx', 'part.fbx')
    const mixer = new THREE.AnimationMixer(result.root)
    mixer.clipAction(result.animations![0]!).play()
    mixer.setTime(0.5)
    getModelDimensions(result.root)
    expect(root.getWorldPosition(new THREE.Vector3()).x).toBeCloseTo(0.5)
    expect(root.quaternion.y).toBeCloseTo(Math.SQRT1_2)
    expect(result.root.position.x).toBe(0)
    expect(result.root.quaternion.y).toBe(0)
    expect(root.animations[0]!.tracks.map((track) => track.name)).toEqual(['.position', '.quaternion'])
    mixer.stopAllAction()
    mixer.uncacheRoot(result.root)
  })

  it('cancels a user dismissal without wrapping or disposing resources owned by the caller', async () => {
    const root = model()
    const dispose = vi.spyOn(root.geometry, 'dispose')
    await expect(normalizeModelUnits(root, 'stl', 'part.stl', async () => null)).rejects.toBeInstanceOf(OperationCancelled)
    expect(root.parent).toBeNull()
    expect(root.scale.toArray()).toEqual([1, 1, 1])
    expect(dispose).not.toHaveBeenCalled()
  })

  it('rejects an unsupported unit from an untyped resolver instead of applying NaN scale', async () => {
    const root = model()
    const resolver = async () => 'invalid' as SourceUnit
    await expect(normalizeModelUnits(root, 'stl', 'part.stl', resolver)).rejects.toThrow('Unsupported model source unit')
    expect(root.parent).toBeNull()
  })

  it('does not invoke a resolver after an already-aborted request', async () => {
    const controller = new AbortController()
    controller.abort()
    const resolver = vi.fn<ResolveImportUnit>()
    await expect(normalizeModelUnits(model(), 'stl', 'part.stl', resolver, controller.signal)).rejects.toBeInstanceOf(OperationCancelled)
    expect(resolver).not.toHaveBeenCalled()
  })

  it('releases an aborted unit wait even if a resolver ignores its signal', async () => {
    const root = model()
    const controller = new AbortController()
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    let answer!: (value: SourceUnit) => void
    const resolver: ResolveImportUnit = () => new Promise((resolve) => { answer = resolve })
    const waiting = normalizeModelUnits(root, 'stl', 'part.stl', resolver, controller.signal)
    const rejected = expect(waiting).rejects.toBeInstanceOf(OperationCancelled)
    await Promise.resolve()
    controller.abort()
    await rejected
    answer('mm')
    await Promise.resolve()
    expect(root.parent).toBeNull()
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
  })

  it('cleans the abort listener after resolver success and synchronous failure', async () => {
    const controller = new AbortController()
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    await normalizeModelUnits(model(), 'stl', 'part.stl', async () => 'm', controller.signal)
    expect(remove).toHaveBeenCalledOnce()
    const failure = new Error('resolver failed')
    await expect(normalizeModelUnits(model(), 'obj', 'part.obj', () => { throw failure }, controller.signal)).rejects.toBe(failure)
    expect(remove).toHaveBeenCalledTimes(2)
  })
})

describe('model dimensions', () => {
  it('accounts for hierarchy rotation and non-uniform model transforms before asking for units', () => {
    const root = new THREE.Group()
    const mesh = model()
    mesh.scale.set(2, 3, 4)
    root.add(mesh)
    root.rotation.z = Math.PI / 2
    const [x, y, z] = getModelDimensions(root)
    expect(x).toBeCloseTo(3000)
    expect(y).toBeCloseTo(4000)
    expect(z).toBeCloseTo(2000)
  })

  it('returns zero bounds for an empty model', () => {
    expect(getModelDimensions(new THREE.Group())).toEqual([0, 0, 0])
  })

  it.each(['duplicate', 'children-cycle', 'parent-cycle'] as const)('rejects a %s graph before unit selection', async (kind) => {
    const root = new THREE.Group()
    const child = model()
    root.add(child)
    if (kind === 'duplicate') root.children.push(child)
    if (kind === 'children-cycle') child.children.push(root)
    if (kind === 'parent-cycle') root.parent = child
    const resolver = vi.fn<ResolveImportUnit>()
    await expect(normalizeModelUnits(root, 'obj', 'invalid.obj', resolver)).rejects.toThrow('cycle or repeated object identity')
    expect(resolver).not.toHaveBeenCalled()
  })

  it('rejects non-finite model placement without reporting zero dimensions', () => {
    const root = model()
    root.position.x = Infinity
    expect(() => getModelDimensions(root)).toThrow('non-finite coordinates')
  })

  it('rejects non-finite geometry bounds without reporting zero dimensions', () => {
    const root = model()
    root.geometry.boundingBox = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(Infinity, 1, 1))
    expect(() => getModelDimensions(root)).toThrow('non-finite coordinates')
  })

  it('reuses static geometry bounds while updating world transforms', () => {
    const root = model()
    const compute = vi.spyOn(root.geometry, 'computeBoundingBox')
    expect(getModelDimensions(root)).toEqual([2000, 1000, 500])
    root.scale.setScalar(2)
    expect(getModelDimensions(root)).toEqual([4000, 2000, 1000])
    expect(compute).toHaveBeenCalledOnce()
  })

  it('measures the current morph pose rather than the union of all targets', () => {
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 1, 1], 3))
    geometry.morphAttributes.position = [new THREE.Float32BufferAttribute([0, 0, 0, 3, 3, 3], 3)]
    const root = new THREE.Mesh(geometry)
    expect(getModelDimensions(root)).toEqual([1, 1, 1])
    root.morphTargetInfluences![0] = 0.5
    expect(getModelDimensions(root)).toEqual([2, 2, 2])
    root.morphTargetInfluences![0] = 1
    expect(getModelDimensions(root)).toEqual([3, 3, 3])
  })

  it('recalculates skinned bounds after bones move even if the mesh was visited first', () => {
    const geometry = new THREE.BufferGeometry()
      .setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 1, 1], 3))
      .setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 0, 0, 0, 1, 0, 0, 0], 4))
      .setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0], 4))
    const first = new THREE.Bone()
    const second = new THREE.Bone()
    const mesh = new THREE.SkinnedMesh(geometry)
    mesh.bind(new THREE.Skeleton([first, second]))
    const root = new THREE.Group().add(first, second, mesh)
    expect(getModelDimensions(root)).toEqual([1, 1, 1])
    second.position.set(2, 2, 2)
    expect(getModelDimensions(root)).toEqual([3, 3, 3])
  })

  it('handles a 10,000-node deep hierarchy without recursive stack overflow', () => {
    const root = new THREE.Group()
    let parent = root
    for (let index = 0; index < 10_000; index++) {
      const child = new THREE.Group()
      parent.add(child)
      parent = child
    }
    parent.add(model())
    expect(getModelDimensions(root)).toEqual([2000, 1000, 500])
  })

  it.each(['obj', 'las'] satisfies ModelFormat[])('includes negative axes for %s without guessing a unit from size', async (format) => {
    const root = model()
    root.scale.set(-1, 1, -1)
    const result = await normalizeModelUnits(root, format, `negative.${format}`, async () => 'mm')
    expect(getModelDimensions(result.root)).toEqual([2, 1, 0.5])
    expect(root.scale.toArray()).toEqual([-1, 1, -1])
  })
})
