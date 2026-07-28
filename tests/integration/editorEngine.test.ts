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
import { disposeCollectedModelResources } from '@/editor/ResourceRegistry'
import { SelectionController } from '@/editor/SelectionController'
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
  disposeError: Error | undefined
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
    if (this.disposeError !== undefined) {
      throw this.disposeError
    }
  }
}

class TestControls implements ControlsPort {
  readonly target = new THREE.Vector3()
  disposeCount = 0
  disposeError: Error | undefined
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
    if (this.disposeError !== undefined) {
      throw this.disposeError
    }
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

function oneGeometryResource(): {
  resources: CollectedModelResources
  dispose: ReturnType<typeof vi.spyOn>
} {
  const geometry = new THREE.BufferGeometry()
  return {
    resources: {
      ...emptyResources(),
      geometries: new Set([geometry]),
    },
    dispose: vi.spyOn(geometry, 'dispose'),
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
  it('snapshots record getters before acquiring caller resources', () => {
    const { engine } = mountedEngine()
    const root = new THREE.Group()
    const tracked = oneGeometryResource()
    const iterateGeometries = vi.spyOn(
      tracked.resources.geometries,
      Symbol.iterator,
    )
    const lateGetterError = new Error('late record getter failed')
    const model = importedModel(root, 'late-getter.glb', tracked.resources)
    Object.defineProperty(model, 'source', {
      configurable: true,
      get() {
        throw lateGetterError
      },
    })

    expect(() => engine.registerModel(model)).toThrow(lateGetterError)
    expect(iterateGeometries).not.toHaveBeenCalled()
    expect(root.parent).toBeNull()
    expect(engine.getObject(root.uuid as ObjectUuid)).toBeUndefined()
    expect(engine.listModelIds()).toEqual([])
    expect(tracked.dispose).not.toHaveBeenCalled()

    disposeCollectedModelResources(tracked.resources)
    expect(tracked.dispose).toHaveBeenCalledTimes(1)
    expect(() => engine.dispose()).not.toThrow()
    expect(tracked.dispose).toHaveBeenCalledTimes(1)
  })

  it('keeps caller ownership when record preparation fails', () => {
    const { engine } = mountedEngine()
    const root = new THREE.Group()
    const tracked = oneGeometryResource()
    const preparationError = new Error('animation preparation failed')
    const animations = new Proxy([] as THREE.AnimationClip[], {
      get(target, property, receiver) {
        if (property === Symbol.iterator) {
          return () => {
            throw preparationError
          }
        }
        return Reflect.get(target, property, receiver)
      },
    })
    const model: ImportedModel = {
      ...importedModel(root, 'prepare.glb', tracked.resources),
      animations,
    }

    expect(() => engine.registerModel(model)).toThrow(preparationError)
    expect(root.parent).toBeNull()
    expect(engine.getObject(root.uuid as ObjectUuid)).toBeUndefined()
    expect(engine.listModelIds()).toEqual([])
    expect(tracked.dispose).not.toHaveBeenCalled()

    disposeCollectedModelResources(tracked.resources)
    expect(tracked.dispose).toHaveBeenCalledTimes(1)
    engine.dispose()
  })

  it('rolls back partial index preparation without replacing its error', () => {
    const { engine } = mountedEngine()
    const root = new THREE.Group()
    const child = new THREE.Group()
    root.add(child)
    const tracked = oneGeometryResource()
    const preparationError = new Error('index preparation failed')
    const cleanupError = new Error('index rollback cleanup failed')
    const childrenDescriptor = Object.getOwnPropertyDescriptor(
      child,
      'children',
    )
    let childrenReads = 0
    Object.defineProperty(child, 'children', {
      configurable: true,
      get() {
        childrenReads += 1
        throw childrenReads === 1 ? preparationError : cleanupError
      },
    })

    let thrown: unknown
    try {
      engine.registerModel(importedModel(root, 'index.glb', tracked.resources))
    } catch (error: unknown) {
      thrown = error
    } finally {
      if (childrenDescriptor !== undefined) {
        Object.defineProperty(child, 'children', childrenDescriptor)
      }
    }

    expect(thrown).toBe(preparationError)
    expect(root.parent).toBeNull()
    expect(engine.getObject(root.uuid as ObjectUuid)).toBeUndefined()
    expect(engine.getObject(child.uuid as ObjectUuid)).toBeUndefined()
    expect(engine.listModelIds()).toEqual([])
    expect(tracked.dispose).not.toHaveBeenCalled()

    disposeCollectedModelResources(tracked.resources)
    expect(tracked.dispose).toHaveBeenCalledTimes(1)
    engine.dispose()
  })

  it('detaches a root after Three add fails and preserves the add error', () => {
    const { engine } = mountedEngine()
    const root = new THREE.Group()
    const child = new THREE.Group()
    root.add(child)
    const tracked = oneGeometryResource()
    const addError = new Error('model root add failed')
    const rollbackError = new Error('model root detach failed')
    const failAdd = (): void => {
      throw addError
    }
    const failRemoval = (): void => {
      throw rollbackError
    }
    root.addEventListener('added', failAdd)
    root.addEventListener('removed', failRemoval)

    let thrown: unknown
    try {
      engine.registerModel(importedModel(root, 'add.glb', tracked.resources))
    } catch (error: unknown) {
      thrown = error
    } finally {
      root.removeEventListener('added', failAdd)
      root.removeEventListener('removed', failRemoval)
    }

    expect(thrown).toBe(addError)
    expect(root.parent).toBeNull()
    expect(engine.getObject(root.uuid as ObjectUuid)).toBeUndefined()
    expect(engine.getObject(child.uuid as ObjectUuid)).toBeUndefined()
    expect(engine.listModelIds()).toEqual([])
    expect(tracked.dispose).not.toHaveBeenCalled()

    disposeCollectedModelResources(tracked.resources)
    expect(tracked.dispose).toHaveBeenCalledTimes(1)
    engine.dispose()
  })

  it('isolates event listeners from each other and committed mutations', () => {
    const { engine } = mountedEngine()
    const received: EngineEvent[] = []
    engine.subscribe(() => {
      throw new Error('listener failed')
    })
    engine.subscribe((event) => received.push(event))
    const root = new THREE.Group()

    let returnedModelId: ModelId | undefined
    let thrown: unknown
    try {
      returnedModelId = engine.registerModel(
        importedModel(root, 'events.glb'),
      )
    } catch (error: unknown) {
      thrown = error
    }

    expect(thrown).toBeUndefined()
    expect(returnedModelId).toBeDefined()
    expect(engine.listModelIds()).toEqual([returnedModelId])
    expect(received).toEqual([
      { type: 'model-added', modelId: returnedModelId },
    ])
    engine.dispose()
  })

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

  it('finishes removing a selected model when helper cleanup fails', () => {
    const { engine, renderer } = mountedEngine()
    const rootGeometry = new THREE.BoxGeometry()
    const root = new THREE.Mesh(
      rootGeometry,
      new THREE.MeshBasicMaterial(),
    )
    const disposeRootGeometry = vi.spyOn(rootGeometry, 'dispose')
    const modelId = engine.registerModel(
      importedModel(root, 'selected.glb', {
        ...emptyResources(),
        geometries: new Set([rootGeometry]),
      }),
    )
    engine.setSelection(root.uuid as ObjectUuid)
    const helper = renderer.renderedScenes
      .at(-1)
      ?.getObjectByName(EDITOR_HELPER_LAYER_NAME)
      ?.children.at(0) as
      | THREE.LineSegments<THREE.BufferGeometry, THREE.Material>
      | undefined
    expect(helper).toBeDefined()
    const disposeHelperGeometry = vi
      .spyOn(helper!.geometry, 'dispose')
      .mockImplementation(() => {
        throw new Error('helper geometry cleanup failed')
      })
    const disposeHelperMaterial = vi.spyOn(helper!.material, 'dispose')

    expect(() => engine.removeModel(modelId)).toThrow(
      'helper geometry cleanup failed',
    )
    expect(disposeHelperGeometry).toHaveBeenCalledTimes(1)
    expect(disposeHelperMaterial).toHaveBeenCalledTimes(1)
    expect(disposeRootGeometry).toHaveBeenCalledTimes(1)
    expect(helper?.parent).toBeNull()
    expect(root.parent).toBeNull()
    expect(engine.getModel(modelId)).toBeUndefined()
    expect(engine.getObject(root.uuid as ObjectUuid)).toBeUndefined()

    expect(() => engine.removeModel(modelId)).not.toThrow()
    expect(() => engine.dispose()).not.toThrow()
    expect(disposeHelperGeometry).toHaveBeenCalledTimes(1)
    expect(disposeHelperMaterial).toHaveBeenCalledTimes(1)
    expect(disposeRootGeometry).toHaveBeenCalledTimes(1)
  })

  it('clears every model even when several lease releases fail', () => {
    const { engine } = mountedEngine()
    const firstRoot = new THREE.Group()
    const secondRoot = new THREE.Group()
    const first = oneGeometryResource()
    const second = oneGeometryResource()
    first.dispose.mockImplementation(() => {
      throw new Error('first model cleanup failed')
    })
    second.dispose.mockImplementation(() => {
      throw new Error('second model cleanup failed')
    })
    const firstId = engine.registerModel(
      importedModel(firstRoot, 'first-error.glb', first.resources),
    )
    const secondId = engine.registerModel(
      importedModel(secondRoot, 'second-error.glb', second.resources),
    )

    expect(() => engine.clearModels()).toThrow(
      'first model cleanup failed',
    )
    expect(engine.listModelIds()).toEqual([])
    expect(engine.getObject(firstRoot.uuid as ObjectUuid)).toBeUndefined()
    expect(engine.getObject(secondRoot.uuid as ObjectUuid)).toBeUndefined()
    expect(firstRoot.parent).toBeNull()
    expect(secondRoot.parent).toBeNull()
    expect(first.dispose).toHaveBeenCalledTimes(1)
    expect(second.dispose).toHaveBeenCalledTimes(1)

    expect(() => engine.clearModels()).not.toThrow()
    expect(() => engine.dispose()).not.toThrow()
    expect(first.dispose).toHaveBeenCalledTimes(1)
    expect(second.dispose).toHaveBeenCalledTimes(1)
    expect(engine.getModel(firstId)).toBeUndefined()
    expect(engine.getModel(secondId)).toBeUndefined()
  })
})

describe('EditorEngine selection', () => {
  it('rolls back and disposes a helper when its childadded event throws', () => {
    const helperLayer = new THREE.Group()
    const selected = new THREE.Mesh(
      new THREE.BoxGeometry(),
      new THREE.MeshBasicMaterial(),
    )
    const addError = new Error('helper childadded failed')
    let disposeGeometry:
      | ReturnType<typeof vi.spyOn>
      | undefined
    let disposeMaterial:
      | ReturnType<typeof vi.spyOn>
      | undefined
    helperLayer.addEventListener('childadded', (event) => {
      const helper = event.child as THREE.BoxHelper
      disposeGeometry = vi.spyOn(helper.geometry, 'dispose')
      disposeMaterial = vi.spyOn(helper.material, 'dispose')
      throw addError
    })
    const renderedSelections: Array<ObjectUuid | null> = []
    const requestRender = vi.fn()
    const controller = new SelectionController({
      camera: new THREE.PerspectiveCamera(),
      helperLayer,
      listModelRoots: () => [selected],
      resolveObject: (uuid) =>
        uuid === selected.uuid ? selected : undefined,
      getViewportRect: () => undefined,
      onSelectionRendered: (uuid) => renderedSelections.push(uuid),
      requestRender,
    })

    expect(() =>
      controller.setSelection(selected.uuid as ObjectUuid),
    ).toThrow(addError)
    expect(helperLayer.children).toHaveLength(0)
    expect(controller.getSelection()).toBeNull()
    expect(renderedSelections).toEqual([null])
    expect(requestRender).toHaveBeenCalledTimes(1)
    expect(disposeGeometry).toHaveBeenCalledTimes(1)
    expect(disposeMaterial).toHaveBeenCalledTimes(1)

    expect(() => controller.dispose()).not.toThrow()
    expect(() => controller.dispose()).not.toThrow()
    expect(disposeGeometry).toHaveBeenCalledTimes(1)
    expect(disposeMaterial).toHaveBeenCalledTimes(1)
  })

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

  it('exhausts disposal after model, helper, controls, and renderer failures', () => {
    const { engine, renderer, controls, container } = mountedEngine()
    const firstRoot = new THREE.Mesh(
      new THREE.BoxGeometry(),
      new THREE.MeshBasicMaterial(),
    )
    const secondRoot = new THREE.Group()
    const first = oneGeometryResource()
    const second = oneGeometryResource()
    first.dispose.mockImplementation(() => {
      throw new Error('first model disposal failed')
    })
    second.dispose.mockImplementation(() => {
      throw new Error('second model disposal failed')
    })
    engine.registerModel(
      importedModel(firstRoot, 'dispose-first.glb', first.resources),
    )
    engine.registerModel(
      importedModel(secondRoot, 'dispose-second.glb', second.resources),
    )
    engine.setSelection(firstRoot.uuid as ObjectUuid)
    const helper = renderer.renderedScenes
      .at(-1)
      ?.getObjectByName(EDITOR_HELPER_LAYER_NAME)
      ?.children.at(0) as
      | THREE.LineSegments<THREE.BufferGeometry, THREE.Material>
      | undefined
    expect(helper).toBeDefined()
    const disposeHelperGeometry = vi
      .spyOn(helper!.geometry, 'dispose')
      .mockImplementation(() => {
        throw new Error('helper disposal failed')
      })
    const disposeHelperMaterial = vi
      .spyOn(helper!.material, 'dispose')
      .mockImplementation(() => {
        throw new Error('helper material disposal failed')
      })
    controls.disposeError = new Error('controls disposal failed')
    renderer.disposeError = new Error('renderer disposal failed')
    const received: EngineEvent[] = []
    engine.subscribe((event) => received.push(event))

    expect(() => engine.dispose()).toThrow('helper disposal failed')
    expect(engine.listModelIds()).toEqual([])
    expect(engine.getObject(firstRoot.uuid as ObjectUuid)).toBeUndefined()
    expect(engine.getObject(secondRoot.uuid as ObjectUuid)).toBeUndefined()
    expect(firstRoot.parent).toBeNull()
    expect(secondRoot.parent).toBeNull()
    expect(first.dispose).toHaveBeenCalledTimes(1)
    expect(second.dispose).toHaveBeenCalledTimes(1)
    expect(disposeHelperGeometry).toHaveBeenCalledTimes(1)
    expect(disposeHelperMaterial).toHaveBeenCalledTimes(1)
    expect(controls.disposeCount).toBe(1)
    expect(renderer.disposeCount).toBe(1)
    expect(container.contains(renderer.domElement)).toBe(false)

    const contextLost = new Event('webglcontextlost', {
      cancelable: true,
    })
    const receivedCount = received.length
    renderer.domElement.dispatchEvent(contextLost)
    renderer.domElement.dispatchEvent(new Event('webglcontextrestored'))
    controls.dispatchChange()
    expect(contextLost.defaultPrevented).toBe(false)
    expect(received).toHaveLength(receivedCount)

    expect(() => engine.dispose()).not.toThrow()
    expect(first.dispose).toHaveBeenCalledTimes(1)
    expect(second.dispose).toHaveBeenCalledTimes(1)
    expect(disposeHelperGeometry).toHaveBeenCalledTimes(1)
    expect(disposeHelperMaterial).toHaveBeenCalledTimes(1)
    expect(controls.disposeCount).toBe(1)
    expect(renderer.disposeCount).toBe(1)
  })

  it('does not retain a queued frame with a synchronous scheduler', () => {
    const renderer = new TestRenderer()
    const controls = new TestControls()
    const container = document.createElement('div')
    document.body.append(container)
    let nextFrameId = 1
    const engine = new EditorEngine({
      rendererFactory: () => renderer,
      controlsFactory: () => controls,
      scheduleRender: (callback) => {
        callback(performance.now())
        const frameId = nextFrameId
        nextFrameId += 1
        return frameId
      },
      cancelRender: () => undefined,
    })

    engine.mount(container)
    const renderCount = renderer.renderedScenes.length
    engine.requestRender()
    engine.requestRender()

    expect(renderer.renderedScenes).toHaveLength(renderCount + 2)
    engine.dispose()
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
