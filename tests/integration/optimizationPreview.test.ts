import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { EditorEngine, type RendererPort } from '@/editor/EditorEngine'
import { OptimizationPreview } from '@/editor/OptimizationPreview'
import type { BatchId, ImportedModel, ObjectUuid } from '@/types/editor'
import { analyzeModel } from '@/utils/modelStatistics'

function model(name = 'source', source?: ImportedModel): ImportedModel {
  const root = new THREE.Group()
  root.name = name
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
  mesh.userData = { businessId: 'part-7', value: 0 }
  root.add(mesh)
  if (source) {
    root.uuid = source.root.uuid
    mesh.uuid = source.root.children[0]!.uuid
    mesh.userData = structuredClone(source.root.children[0]!.userData)
  }
  const analysis = analyzeModel(root, [])
  return { root, animations: [], source: { batchId: 'batch' as BatchId, fileName: 'source.glb', virtualPath: 'source.glb', format: 'glb', byteLength: 128,
    units: { sourceUnit: 'mm', metersPerUnit: 0.001, workspaceUnit: 'm', origin: 'user' } }, ...analysis }
}

function engine(options: ConstructorParameters<typeof EditorEngine>[0] = {}) {
  return new EditorEngine({ scheduleRender: () => 1, cancelRender: () => {}, ...options })
}

describe('optimization model versions', () => {
  it('keeps preview outside committed models and releases replaced/cancelled previews', () => {
    const subject = engine(), original = model(), id = subject.registerModel(original)
    const a = model('a', original), b = model('b', original)
    const disposeA = vi.spyOn([...a.resources.geometries][0]!, 'dispose')
    const disposeB = vi.spyOn([...b.resources.geometries][0]!, 'dispose')
    subject.setOptimizationPreview(id, a)
    expect(subject.listModels()).toHaveLength(1)
    expect(subject.getModel(id)?.root).toBe(original.root)
    expect(subject.getObject(original.root.uuid as ObjectUuid)).toBe(original.root)
    expect(subject.getHistoryState().canUndo).toBe(false)
    subject.setOptimizationPreview(id, b)
    expect(disposeA).toHaveBeenCalledTimes(1)
    subject.clearOptimizationPreview()
    subject.clearOptimizationPreview()
    expect(disposeB).toHaveBeenCalledTimes(1)
    subject.dispose()
  })

  it('applies exactly once and traverses metadata edits across model versions', () => {
    const subject = engine(), original = model(), id = subject.registerModel(original)
    const uuid = original.root.children[0]!.uuid as ObjectUuid
    subject.updateUserData(uuid, { businessId: 'part-7', value: 1 })
    subject.setSelection(uuid)
    const result = model('optimized', original)
    subject.setOptimizationPreview(id, result)
    const events: string[] = []
    subject.subscribe(event => events.push(event.type))
    expect(subject.applyOptimizationPreview(id, 1)).toBe(true)
    expect(subject.getModel(id)?.root).toBe(result.root)
    expect(result.root.parent?.name).toBe('editor-model-root-layer')
    expect(subject.getModel(id)?.source).toEqual(original.source)
    expect(subject.getModel(id)?.contentRevision).toBe(2)
    expect(subject.getObject(uuid)).toBe(result.root.children[0])
    expect(subject.applyOptimizationPreview(id, 1)).toBe(false)
    subject.updateUserData(uuid, { businessId: 'part-7', value: 2 })
    subject.undo()
    expect(subject.getObject(uuid)?.userData.value).toBe(1)
    expect(subject.undo()?.kind).toBe('model-version')
    expect(subject.getModel(id)?.root).toBe(original.root)
    subject.undo()
    expect(subject.getObject(uuid)?.userData.value).toBe(0)
    subject.redo(); subject.redo(); subject.redo()
    expect(subject.getModel(id)?.root).toBe(result.root)
    expect(subject.getObject(uuid)?.userData.value).toBe(2)
    expect(events.filter(type => type === 'model-replaced')).toHaveLength(3)
    subject.dispose()
  })

  it('rejects stale results and releases both retained versions when a model is removed', () => {
    const subject = engine(), original = model(), id = subject.registerModel(original)
    const result = model('optimized', original)
    const originalDisposed = vi.spyOn([...original.resources.geometries][0]!, 'dispose')
    const resultDisposed = vi.spyOn([...result.resources.geometries][0]!, 'dispose')
    subject.setOptimizationPreview(id, result)
    expect(subject.applyOptimizationPreview(id, 99)).toBe(false)
    expect(subject.getModel(id)?.root).toBe(original.root)
    expect(subject.applyOptimizationPreview(id, 0)).toBe(true)
    subject.undo(); subject.redo()
    expect(originalDisposed).not.toHaveBeenCalled()
    expect(resultDisposed).not.toHaveBeenCalled()
    subject.removeModel(id)
    expect(originalDisposed).toHaveBeenCalledTimes(1)
    expect(resultDisposed).toHaveBeenCalledTimes(1)
    subject.dispose()
    expect(resultDisposed).toHaveBeenCalledTimes(1)
  })

  it('releases a discarded optimization redo branch', () => {
    const subject = engine(), original = model(), id = subject.registerModel(original)
    const result = model('optimized', original)
    const disposed = vi.spyOn([...result.resources.geometries][0]!, 'dispose')
    subject.setOptimizationPreview(id, result)
    subject.applyOptimizationPreview(id, 0)
    subject.undo()
    subject.updateUserData(original.root.uuid as ObjectUuid, { updated: true })
    expect(disposed).toHaveBeenCalledTimes(1)
    expect(subject.getHistoryState().canRedo).toBe(false)
    subject.dispose()
  })

  it('keeps transform history across versions and restores reset baselines', () => {
    const subject = engine(), original = model(), id = subject.registerModel(original)
    const object = original.root.children[0]!, uuid = object.uuid as ObjectUuid
    subject.setSelection(uuid)
    object.position.set(3, 4, 5)
    expect(subject.resetSelectedTransform()).toBe(true)
    const result = model('optimized', original)
    subject.setOptimizationPreview(id, result)
    expect(subject.applyOptimizationPreview(id, 1)).toBe(true)
    subject.undo(); subject.undo()
    expect(subject.getObject(uuid)?.position.toArray()).toEqual([3, 4, 5])
    subject.redo(); subject.redo()
    expect(subject.getModel(id)?.root).toBe(result.root)
    expect(subject.getObject(uuid)?.position.toArray()).toEqual([0, 0, 0])
    subject.dispose()
  })

  it('does not apply a preview after the baseline was edited, even with a fresh revision argument', () => {
    const subject = engine(), original = model(), id = subject.registerModel(original)
    subject.setOptimizationPreview(id, model('optimized', original))
    subject.updateUserData(original.root.uuid as ObjectUuid, { changed: true })
    expect(subject.applyOptimizationPreview(id, 1)).toBe(false)
    expect(subject.getModel(id)?.root).toBe(original.root)
    subject.dispose()
  })

  it('freezes picking and transform resets while previewing and restores the requested interaction state', () => {
    const subject = engine(), original = model(), id = subject.registerModel(original)
    const mesh = original.root.children[0]!, uuid = mesh.uuid as ObjectUuid
    subject.setSelection(uuid)
    mesh.position.x = 4
    subject.setOptimizationPreview(id, model('optimized', original))
    subject.setOptimizationView('split', 'material')
    subject.setTransformInteractionEnabled(true)
    expect(subject.pick(100, 100)).toBe(uuid)
    expect(subject.resetSelectedTransform()).toBe(false)
    expect(mesh.position.x).toBe(4)
    subject.clearOptimizationPreview()
    expect(subject.resetSelectedTransform()).toBe(true)
    mesh.position.x = 5
    subject.setTransformInteractionEnabled(false)
    subject.setOptimizationPreview(id, model('next', original))
    subject.clearOptimizationPreview()
    expect(subject.resetSelectedTransform()).toBe(false)
    subject.setTransformInteractionEnabled(true)
    expect(subject.resetSelectedTransform()).toBe(true)
    subject.dispose()
  })

  it('bakes current morph positions into owned vertex helpers and disposes the helpers only', () => {
    const source = model(), mesh = source.root.children[0] as THREE.Mesh
    const position = mesh.geometry.getAttribute('position')
    const morph = position.clone()
    for (let i = 0; i < morph.count; i++) morph.setX(i, morph.getX(i) + 2)
    mesh.geometry.morphAttributes.position = [morph]
    mesh.updateMorphTargets()
    mesh.morphTargetInfluences![0] = 0.5
    const stage = new OptimizationPreview(source.root, model('result').root)
    stage.setView('original', 'vertices')
    const helper = stage.layer.children[1]!.children[0] as THREE.Points
    expect(helper.geometry).not.toBe(mesh.geometry)
    expect(helper.geometry.getAttribute('position').getX(0)).toBeCloseTo(position.getX(0) + 1)
    const helperDisposed = vi.spyOn(helper.geometry, 'dispose'), sourceDisposed = vi.spyOn(mesh.geometry, 'dispose')
    stage.dispose()
    expect(helperDisposed).toHaveBeenCalledOnce()
    expect(sourceDisposed).not.toHaveBeenCalled()
  })

  it('rejects unsupported instance vertex visualization without silently showing a base mesh', () => {
    const source = model(), root = new THREE.Group()
    root.add(new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 2))
    const stage = new OptimizationPreview(source.root, root)
    expect(() => stage.setView('result', 'vertices')).toThrow(/实例/u)
    stage.setView('result', 'material')
    stage.dispose()
  })

  it('uses the posed skin positions for vertex inspection', () => {
    const root = new THREE.Group(), geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0], 3))
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0], 4))
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0], 4))
    const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial()), bone = new THREE.Bone()
    mesh.add(bone); root.add(mesh)
    mesh.bind(new THREE.Skeleton([bone]))
    bone.position.y = 2
    root.updateMatrixWorld(true)
    const stage = new OptimizationPreview(root, model('result').root)
    stage.setView('original', 'vertices')
    const helper = stage.layer.children[1]!.children[0] as THREE.Points
    expect(helper.geometry.getAttribute('position').getY(0)).toBe(2)
    expect(geometry.getAttribute('position').getY(0)).toBe(0)
    stage.dispose()
  })

  it('cleans partially constructed vertex helpers and preserves the previous display after rejection', () => {
    const source = model(), result = model('result')
    for (const item of [source, result]) {
      const mesh = item.root.children[0] as THREE.Mesh
      mesh.geometry.morphAttributes.position = [mesh.geometry.getAttribute('position').clone()]
      mesh.updateMorphTargets(); mesh.morphTargetInfluences![0] = 0.5
    }
    result.root.add(new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 2))
    const stage = new OptimizationPreview(source.root, result.root)
    stage.setView('split', 'wireframe')
    const oldChildren = [...stage.layer.children]
    const geometryDisposal = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose')
    const materialDisposal = vi.spyOn(THREE.Material.prototype, 'dispose')
    try {
      expect(() => stage.setView('result', 'vertices')).toThrow(/实例/u)
      expect(stage.layer.children).toEqual(oldChildren)
      expect(geometryDisposal).toHaveBeenCalledTimes(2)
      expect(materialDisposal).toHaveBeenCalledTimes(2)
      expect(geometryDisposal.mock.instances).not.toContain((source.root.children[0] as THREE.Mesh).geometry)
      expect(geometryDisposal.mock.instances).not.toContain((result.root.children[0] as THREE.Mesh).geometry)
    } finally {
      geometryDisposal.mockRestore(); materialDisposal.mockRestore(); stage.dispose()
    }
  })

  it('releases an evicted version and keeps the active result alive until disposal', () => {
    const subject = engine(), original = model(), id = subject.registerModel(original)
    const result = model('optimized', original)
    const oldDisposed = vi.spyOn([...original.resources.geometries][0]!, 'dispose')
    const activeDisposed = vi.spyOn([...result.resources.geometries][0]!, 'dispose')
    subject.setOptimizationPreview(id, result)
    subject.applyOptimizationPreview(id, 0)
    for (let value = 1; value <= 100; value++) subject.updateUserData(result.root.uuid as ObjectUuid, { value })
    expect(oldDisposed).toHaveBeenCalledTimes(1)
    expect(activeDisposed).not.toHaveBeenCalled()
    subject.dispose()
    expect(activeDisposed).toHaveBeenCalledTimes(1)
  })

  it('shares retained versions across consecutive optimizations and frees each once', () => {
    const subject = engine(), original = model(), id = subject.registerModel(original)
    const a = model('a', original), b = model('b', original)
    const disposals = [original, a, b].map(item => vi.spyOn([...item.resources.geometries][0]!, 'dispose'))
    subject.setOptimizationPreview(id, a); subject.applyOptimizationPreview(id, 0)
    subject.setOptimizationPreview(id, b); subject.applyOptimizationPreview(id, 1)
    subject.undo(); subject.undo(); subject.redo(); subject.redo()
    expect(subject.getModel(id)?.root).toBe(b.root)
    for (const dispose of disposals) expect(dispose).not.toHaveBeenCalled()
    subject.dispose()
    for (const dispose of disposals) expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('rolls back a failed scene attachment without losing indexes or consuming history', () => {
    const diagnostics = vi.fn()
    const subject = engine({ diagnosticReporter: diagnostics }), original = model(), id = subject.registerModel(original)
    const result = model('optimized', original)
    subject.setOptimizationPreview(id, result)
    const fail = () => { throw new Error('attachment failed') }
    result.root.addEventListener('added', fail)
    expect(() => subject.applyOptimizationPreview(id, 0)).toThrow('attachment failed')
    result.root.removeEventListener('added', fail)
    expect(subject.getModel(id)?.root).toBe(original.root)
    expect(subject.getObject(original.root.children[0]!.uuid as ObjectUuid)).toBe(original.root.children[0])
    expect(original.root.parent?.name).toBe('editor-model-root-layer')
    expect(subject.getHistoryState().canUndo).toBe(false)
    expect(diagnostics).toHaveBeenCalledOnce()
    expect(subject.applyOptimizationPreview(id, 0)).toBe(true)
    subject.dispose()
  })

  it('rejects conflicting result identities without disturbing the original model', () => {
    const subject = engine(), original = model(), id = subject.registerModel(original)
    const other = model('other'), otherId = subject.registerModel(other)
    const result = model('optimized', original)
    result.root.children[0]!.uuid = other.root.children[0]!.uuid
    subject.setOptimizationPreview(id, result)
    expect(() => subject.applyOptimizationPreview(id, 0)).toThrow(/identity|UUID/u)
    expect(subject.getModel(id)?.root).toBe(original.root)
    expect(subject.getModel(otherId)?.root).toBe(other.root)
    expect(subject.getHistoryState().canUndo).toBe(false)
    subject.dispose()
  })

  it('enforces a byte budget before changing the committed model', () => {
    const subject = engine({ optimizationHistoryByteBudget: 1 }), original = model(), id = subject.registerModel(original)
    subject.setOptimizationPreview(id, model('optimized', original))
    expect(() => subject.applyOptimizationPreview(id, 0)).toThrow(/budget|预算/u)
    expect(subject.getModel(id)?.root).toBe(original.root)
    expect(subject.getHistoryState().canUndo).toBe(false)
    subject.dispose()
  })

  it('renders split views with one camera and never mutates business material or visibility', () => {
    const renders: { visible: string[]; wireframe: boolean; aspect: number; points: number }[] = []
    let render!: FrameRequestCallback
    const renderer: RendererPort = {
      domElement: document.createElement('canvas'), outputColorSpace: '', toneMapping: THREE.NoToneMapping, toneMappingExposure: 1,
      setPixelRatio() {}, setSize() {}, dispose() {}, setViewport: vi.fn(), setScissor: vi.fn(), setScissorTest: vi.fn(),
      render(scene, camera) {
        const visible: string[] = []
        let wireframe = false, points = 0
        scene.traverseVisible(object => {
          if (object.name === 'source' || object.name === 'optimized') visible.push(object.name)
          if (object instanceof THREE.Mesh) wireframe ||= (object.material as THREE.MeshStandardMaterial).wireframe
          if (object instanceof THREE.Points) points++
        })
        renders.push({ visible, wireframe, points, aspect: (camera as THREE.PerspectiveCamera).aspect })
      },
    }
    const subject = engine({ rendererFactory: () => renderer, scheduleRender: callback => { render = callback; return 1 }, controlsFactory: () => ({ target: new THREE.Vector3(), enabled: true, addEventListener() {}, removeEventListener() {}, update() {}, dispose() {} }) })
    const container = document.createElement('div')
    subject.mount(container)
    subject.resize(800, 400)
    const original = model(), id = subject.registerModel(original), result = model('optimized', original)
    subject.setOptimizationPreview(id, result)
    subject.setOptimizationView('split', 'wireframe')
    render(0)
    expect(renders.map(call => call.visible)).toEqual([['source'], ['optimized']])
    expect(renders.map(call => call.aspect)).toEqual([1, 1])
    expect(renders.every(call => call.wireframe)).toBe(true)
    expect((original.root.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>).material.wireframe).toBe(false)
    expect(original.root.visible).toBe(true)
    expect(renderer.setScissorTest).toHaveBeenLastCalledWith(false)
    subject.setOptimizationView('split', 'vertices')
    render(0)
    expect(renders.slice(-2).map(call => call.points)).toEqual([1, 1])
    expect(original.root.children[0]).toBeInstanceOf(THREE.Mesh)
    subject.setOptimizationView('result', 'material')
    render(0)
    expect(renders.at(-1)?.wireframe).toBe(false)
    expect(renders.at(-1)?.visible).toEqual(['optimized'])
    subject.dispose()
  })
})
