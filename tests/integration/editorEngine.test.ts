import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import {
  EDITOR_HELPER_LAYER_NAME,
  EditorEngine,
  MODEL_ROOT_LAYER_NAME,
  type ControlsPort,
  type RaycasterPort,
  type RendererPort,
} from '@/editor/EditorEngine'
import type {
  BatchId,
  CollectedModelResources,
  EngineEvent,
  ImportedModel,
  ModelId,
  ObjectUuid,
} from '@/types/editor'

function emptyResources(): CollectedModelResources {
  return {
    geometries: new Set(),
    materials: new Set(),
    textures: new Set(),
    skeletons: new Set(),
  }
}

function importedModel(
  root: THREE.Object3D,
  fileName: string,
  resources: CollectedModelResources = emptyResources(),
): ImportedModel {
  return {
    root,
    animations: [],
    source: {
      batchId: 'batch-1' as BatchId,
      fileName,
      virtualPath: fileName,
      format: 'glb',
      byteLength: 128,
    },
    statistics: {
      nodeCount: 1,
      meshCount: 0,
      triangleCount: 0,
      materialCount: resources.materials.size,
      textureCount: resources.textures.size,
      animationCount: 0,
    },
    warnings: [],
    resources,
  }
}

class TestRenderer implements RendererPort {
  readonly domElement = document.createElement('canvas')
  readonly pixelRatios: number[] = []
  readonly sizes: Array<readonly [number, number]> = []
  readonly renderedScenes: THREE.Scene[] = []
  disposeCount = 0
  private width = 0
  private height = 0

  constructor() {
    Object.defineProperty(this.domElement, 'getBoundingClientRect', {
      value: (): DOMRect =>
        DOMRect.fromRect({ x: 0, y: 0, width: this.width, height: this.height }),
    })
  }

  setPixelRatio(value: number): void {
    this.pixelRatios.push(value)
  }

  setSize(width: number, height: number): void {
    this.width = width
    this.height = height
    this.sizes.push([width, height])
  }

  render(scene: THREE.Scene): void {
    this.renderedScenes.push(scene)
  }

  dispose(): void {
    this.disposeCount += 1
  }
}

class TestControls implements ControlsPort {
  readonly target = new THREE.Vector3()
  disposeCount = 0
  updateCount = 0
  private readonly changeListeners = new Set<() => void>()

  addEventListener(type: 'change', listener: () => void): void {
    if (type === 'change') {
      this.changeListeners.add(listener)
    }
  }

  removeEventListener(type: 'change', listener: () => void): void {
    if (type === 'change') {
      this.changeListeners.delete(listener)
    }
  }

  update(): void {
    this.updateCount += 1
  }

  dispose(): void {
    this.disposeCount += 1
    this.changeListeners.clear()
  }

  dispatchChange(): void {
    for (const listener of this.changeListeners) {
      listener()
    }
  }
}

class RenderScheduler {
  private nextId = 1
  private readonly callbacks = new Map<number, FrameRequestCallback>()

  readonly schedule = (callback: FrameRequestCallback): number => {
    const id = this.nextId
    this.nextId += 1
    this.callbacks.set(id, callback)
    return id
  }

  readonly cancel = (id: number): void => {
    this.callbacks.delete(id)
  }

  flush(): void {
    const callbacks = [...this.callbacks.values()]
    this.callbacks.clear()
    for (const callback of callbacks) {
      callback(performance.now())
    }
  }

  get size(): number {
    return this.callbacks.size
  }
}

function mountedEngine(options?: {
  devicePixelRatio?: number
  raycaster?: RaycasterPort
}): {
  engine: EditorEngine
  renderer: TestRenderer
  controls: TestControls
  scheduler: RenderScheduler
  container: HTMLDivElement
} {
  const renderer = new TestRenderer()
  const controls = new TestControls()
  const scheduler = new RenderScheduler()
  const container = document.createElement('div')
  document.body.append(container)
  const engine = new EditorEngine({
    rendererFactory: () => renderer,
    controlsFactory: () => controls,
    raycasterFactory:
      options?.raycaster === undefined ? undefined : () => options.raycaster!,
    devicePixelRatio: () => options?.devicePixelRatio ?? 1,
    scheduleRender: scheduler.schedule,
    cancelRender: scheduler.cancel,
  })

  engine.mount(container)
  scheduler.flush()
  return { engine, renderer, controls, scheduler, container }
}

describe('EditorEngine scene ownership and indexes', () => {
  it('registers real Three objects with Engine-assigned ids and ordinals', () => {
    const { engine, renderer, scheduler } = mountedEngine()
    const events: EngineEvent[] = []
    const unsubscribe = engine.subscribe((event) => events.push(event))
    const firstRoot = new THREE.Group()
    const firstMesh = new THREE.Mesh(
      new THREE.BoxGeometry(),
      new THREE.MeshBasicMaterial(),
    )
    firstRoot.add(firstMesh)
    const secondRoot = new THREE.Group()

    const firstId = engine.registerModel(importedModel(firstRoot, 'first.glb'))
    const secondId = engine.registerModel(importedModel(secondRoot, 'second.glb'))
    scheduler.flush()

    expect(firstId).not.toBe(secondId)
    expect(engine.getModel(firstId)?.instanceOrdinal).toBe(1)
    expect(engine.getModel(secondId)?.instanceOrdinal).toBe(2)
    expect(engine.listModelIds()).toEqual([firstId, secondId])
    expect(engine.listModels()).toEqual([
      engine.getModel(firstId),
      engine.getModel(secondId),
    ])
    expect(engine.getObject(firstMesh.uuid as ObjectUuid)).toBe(firstMesh)
    expect(engine.getOwningModelId(firstMesh.uuid as ObjectUuid)).toBe(firstId)
    expect(firstRoot.parent?.name).toBe(MODEL_ROOT_LAYER_NAME)
    expect(renderer.renderedScenes.at(-1)).toBe(firstRoot.parent?.parent)
    expect(events).toEqual([
      { type: 'model-added', modelId: firstId },
      { type: 'model-added', modelId: secondId },
    ])

    unsubscribe()
    unsubscribe()
    engine.dispose()
  })

  it('regenerates UUIDs for a conflicting object and its descendants', () => {
    const { engine } = mountedEngine()
    const existingRoot = new THREE.Group()
    const existingObject = new THREE.Group()
    existingRoot.add(existingObject)
    engine.registerModel(importedModel(existingRoot, 'existing.glb'))

    const conflictingRoot = new THREE.Group()
    const descendant = new THREE.Group()
    conflictingRoot.add(descendant)
    const conflictingUuid = existingObject.uuid
    const descendantUuid = descendant.uuid
    conflictingRoot.uuid = conflictingUuid

    const modelId = engine.registerModel(
      importedModel(conflictingRoot, 'conflict.glb'),
    )
    const record = engine.getModel(modelId)

    expect(conflictingRoot.uuid).not.toBe(conflictingUuid)
    expect(descendant.uuid).not.toBe(descendantUuid)
    expect(engine.getObject(conflictingUuid as ObjectUuid)).toBe(existingObject)
    expect(engine.getObject(conflictingRoot.uuid as ObjectUuid)).toBe(
      conflictingRoot,
    )
    expect(record?.warnings).toEqual([
      expect.objectContaining({
        code: 'OBJECT_UUID_CONFLICT',
        modelId,
        objectUuid: conflictingRoot.uuid,
      }),
    ])

    engine.dispose()
  })

  it('updates structural userData revisions and accepts only fresh export snapshots', () => {
    const { engine } = mountedEngine()
    const root = new THREE.Group()
    root.userData = { beta: { enabled: true }, alpha: 1 }
    const modelId = engine.registerModel(importedModel(root, 'metadata.glb'))
    const uuid = root.uuid as ObjectUuid

    expect(
      engine.updateUserData(uuid, {
        alpha: 1,
        beta: { enabled: true },
      }),
    ).toEqual({ changed: false, modelId, contentRevision: 0 })

    const replacement = { alpha: 2, beta: { enabled: true } }
    expect(engine.updateUserData(uuid, replacement)).toEqual({
      changed: true,
      modelId,
      contentRevision: 1,
    })
    expect(root.userData).toEqual(replacement)
    expect(root.userData).not.toBe(replacement)

    engine.markExported(new Map([[modelId, 0]]))
    expect(engine.getModel(modelId)?.exportedRevision).toBe(0)
    engine.markExported(new Map([[modelId, 1]]))
    expect(engine.getModel(modelId)?.exportedRevision).toBe(1)

    engine.dispose()
  })

  it('removes and clears scene objects, indexes, and resource leases', () => {
    const { engine } = mountedEngine()
    const sharedGeometry = new THREE.BufferGeometry()
    const disposeGeometry = vi.spyOn(sharedGeometry, 'dispose')
    const firstRoot = new THREE.Mesh(
      sharedGeometry,
      new THREE.MeshBasicMaterial(),
    )
    const secondRoot = new THREE.Mesh(
      sharedGeometry,
      new THREE.MeshBasicMaterial(),
    )
    const shared = {
      ...emptyResources(),
      geometries: new Set([sharedGeometry]),
    }
    const firstId = engine.registerModel(
      importedModel(firstRoot, 'first.glb', shared),
    )
    const secondId = engine.registerModel(
      importedModel(secondRoot, 'second.glb', shared),
    )

    engine.setSelection(firstRoot.uuid as ObjectUuid)
    engine.removeModel(firstId)
    engine.removeModel(firstId)
    expect(engine.getModel(firstId)).toBeUndefined()
    expect(engine.getObject(firstRoot.uuid as ObjectUuid)).toBeUndefined()
    expect(firstRoot.parent).toBeNull()
    expect(disposeGeometry).not.toHaveBeenCalled()

    engine.clearModels()
    expect(engine.getModel(secondId)).toBeUndefined()
    expect(engine.getObject(secondRoot.uuid as ObjectUuid)).toBeUndefined()
    expect(engine.listModelIds()).toEqual([])
    expect(disposeGeometry).toHaveBeenCalledTimes(1)

    engine.dispose()
  })
})

describe('EditorEngine selection', () => {
  it('raycasts real mesh geometry and pick does not mutate selection', () => {
    const { engine, renderer, scheduler } = mountedEngine()
    const root = new THREE.Group()
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
    )
    root.add(mesh)
    engine.registerModel(importedModel(root, 'pick.glb'))
    engine.resize(200, 100)
    scheduler.flush()
    const events: EngineEvent[] = []
    engine.subscribe((event) => events.push(event))

    expect(engine.pick(100, 50)).toBe(mesh.uuid)
    expect(events).toEqual([])

    engine.setSelection(mesh.uuid as ObjectUuid)
    engine.setSelection(mesh.uuid as ObjectUuid)
    scheduler.flush()
    const scene = renderer.renderedScenes.at(-1)
    const helperLayer = scene?.getObjectByName(EDITOR_HELPER_LAYER_NAME)
    expect(helperLayer?.children).toHaveLength(1)
    expect(root.children).toEqual([mesh])
    expect(events).toEqual([
      { type: 'selection-rendered', uuid: mesh.uuid },
    ])

    engine.dispose()
  })

  it('raycasts only Mesh, SkinnedMesh, Line, and Points objects', () => {
    const hit = new THREE.Points(
      new THREE.BufferGeometry(),
      new THREE.PointsMaterial(),
    )
    const captured: THREE.Object3D[] = []
    const raycaster: RaycasterPort = {
      setFromCamera: () => undefined,
      intersectObjects: (objects) => {
        captured.push(...objects)
        return [{ object: hit }]
      },
    }
    const { engine } = mountedEngine({ raycaster })
    const root = new THREE.Group()
    const mesh = new THREE.Mesh()
    const skinnedMesh = new THREE.SkinnedMesh()
    const line = new THREE.Line()
    const sprite = new THREE.Sprite()
    const group = new THREE.Group()
    const bone = new THREE.Bone()
    root.add(mesh, skinnedMesh, line, hit, sprite, group, bone)
    engine.registerModel(importedModel(root, 'supported.glb'))
    engine.resize(100, 100)

    expect(engine.pick(50, 50)).toBe(hit.uuid)
    expect(captured).toEqual([mesh, skinnedMesh, line, hit])

    engine.dispose()
  })

  it('allows tree selection of non-geometric nodes without adding helpers to models', () => {
    const { engine, renderer, scheduler } = mountedEngine()
    const root = new THREE.Group()
    const selectedGroup = new THREE.Group()
    selectedGroup.add(
      new THREE.Mesh(
        new THREE.BoxGeometry(),
        new THREE.MeshBasicMaterial(),
      ),
    )
    const bone = new THREE.Bone()
    root.add(selectedGroup, bone)
    engine.registerModel(importedModel(root, 'tree.glb'))
    const originalChildren = [...root.children]

    engine.setSelection(selectedGroup.uuid as ObjectUuid)
    scheduler.flush()
    engine.setSelection(bone.uuid as ObjectUuid)
    scheduler.flush()

    const helperLayer = renderer.renderedScenes
      .at(-1)
      ?.getObjectByName(EDITOR_HELPER_LAYER_NAME)
    expect(helperLayer?.children).toHaveLength(1)
    expect(root.children).toEqual(originalChildren)

    engine.setSelection(null)
    scheduler.flush()
    expect(helperLayer?.children).toHaveLength(0)

    engine.dispose()
  })
})

describe('EditorEngine viewport lifecycle', () => {
  it('caps pixel ratio, ignores zero-size resize, and renders on demand', () => {
    const { engine, renderer, controls, scheduler } = mountedEngine({
      devicePixelRatio: 3,
    })

    expect(renderer.pixelRatios).toEqual([2])
    expect(engine.pick(0, 0)).toBeNull()
    const sizeCount = renderer.sizes.length
    engine.resize(0, 200)
    expect(renderer.sizes).toHaveLength(sizeCount)

    engine.resize(320, 180)
    engine.requestRender()
    engine.requestRender()
    expect(scheduler.size).toBe(1)
    scheduler.flush()
    expect(renderer.sizes.at(-1)).toEqual([320, 180])

    const renderCount = renderer.renderedScenes.length
    controls.dispatchChange()
    scheduler.flush()
    expect(renderer.renderedScenes).toHaveLength(renderCount + 1)

    engine.dispose()
    expect(engine.pick(0, 0)).toBeNull()
  })

  it('emits context events and disposes renderer, controls, and DOM idempotently', () => {
    const { engine, renderer, controls, container } = mountedEngine()
    const events: EngineEvent[] = []
    engine.subscribe((event) => events.push(event))
    const contextLost = new Event('webglcontextlost', { cancelable: true })

    renderer.domElement.dispatchEvent(contextLost)
    renderer.domElement.dispatchEvent(new Event('webglcontextrestored'))
    expect(contextLost.defaultPrevented).toBe(true)
    expect(events).toEqual([
      { type: 'webgl-context-lost' },
      { type: 'webgl-context-restored' },
    ])

    engine.dispose()
    engine.dispose()
    expect(renderer.disposeCount).toBe(1)
    expect(controls.disposeCount).toBe(1)
    expect(container.contains(renderer.domElement)).toBe(false)
  })

  it('handles duplicate mount, framing boundaries, and unmounted disposal', () => {
    const { engine, renderer, controls, scheduler, container } =
      mountedEngine()
    engine.mount(container)
    expect(renderer.pixelRatios).toEqual([1])

    engine.frameAll()
    engine.frameModel('missing' as ModelId)
    const emptyId = engine.registerModel(
      importedModel(new THREE.Group(), 'empty.glb'),
    )
    engine.frameModel(emptyId)

    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(2, 4, 1),
      new THREE.MeshBasicMaterial(),
    )
    mesh.position.set(4, 2, 0)
    const framedId = engine.registerModel(
      importedModel(mesh, 'framed.glb'),
    )
    const updateCount = controls.updateCount
    engine.frameModel(framedId)
    engine.frameAll()
    scheduler.flush()
    expect(controls.updateCount).toBeGreaterThan(updateCount)

    engine.dispose()
    expect(() =>
      engine.registerModel(importedModel(new THREE.Group(), 'late.glb')),
    ).toThrow('EditorEngine has been disposed.')

    const defaultUnmountedEngine = new EditorEngine()
    defaultUnmountedEngine.dispose()
    defaultUnmountedEngine.dispose()
  })

  it('keeps model ids branded across the public query surface', () => {
    const { engine } = mountedEngine()
    const modelId: ModelId = engine.registerModel(
      importedModel(new THREE.Group(), 'typed.glb'),
    )

    expect(engine.listModelIds()).toContain(modelId)
    engine.dispose()
  })
})
