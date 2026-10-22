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
import { createSafeDiagnosticReporter } from '@/editor/events'
import { disposeCollectedModelResources } from '@/editor/ResourceRegistry'
import { SelectionController } from '@/editor/SelectionController'
import type {
  TransformControlsEvent,
  TransformControlsEventType,
  TransformControlsPort,
} from '@/editor/TransformController'
import type {
  BatchId,
  CollectedModelResources,
  EngineEvent,
  ImportedModel,
  ModelId,
  ObjectUuid,
  TransformMode,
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
      pointCount: 0,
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
  outputColorSpace = THREE.NoColorSpace
  toneMapping = THREE.NoToneMapping
  toneMappingExposure = 0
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
  enabled = true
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

class TestTransformControls implements TransformControlsPort {
  enabled = true
  dragging = false
  object: THREE.Object3D | undefined
  readonly helper = new THREE.Group()
  mode: TransformMode = 'translate'
  disposeCount = 0
  private readonly listeners = new Map<
    TransformControlsEventType,
    Set<(event: TransformControlsEvent) => void>
  >()

  addEventListener(
    type: TransformControlsEventType,
    listener: (event: TransformControlsEvent) => void,
  ): void {
    const listeners = this.listeners.get(type) ?? new Set()
    listeners.add(listener)
    this.listeners.set(type, listeners)
  }

  removeEventListener(
    type: TransformControlsEventType,
    listener: (event: TransformControlsEvent) => void,
  ): void {
    this.listeners.get(type)?.delete(listener)
  }

  attach(object: THREE.Object3D): this {
    this.object = object
    return this
  }

  detach(): this {
    this.object = undefined
    return this
  }

  setMode(mode: TransformMode): void {
    this.mode = mode
  }

  getHelper(): THREE.Object3D {
    return this.helper
  }

  dispose(): void {
    this.disposeCount += 1
    this.listeners.clear()
  }

  dispatch(
    type: TransformControlsEventType,
    event: TransformControlsEvent = {},
  ): void {
    if (type === 'dragging-changed') {
      this.dragging = event.value === true
    }
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event)
    }
  }
}

class RenderScheduler {
  private nextId = 1
  private readonly callbacks = new Map<number, FrameRequestCallback>()
  scheduleError: unknown

  readonly schedule = (callback: FrameRequestCallback): number => {
    if (this.scheduleError !== undefined) {
      throw this.scheduleError
    }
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

function captureThrown(action: () => void): unknown {
  try {
    action()
  } catch (error: unknown) {
    return error
  }
  return undefined
}

function mountedEngine(options?: {
  devicePixelRatio?: number
  raycaster?: RaycasterPort
  diagnosticReporter?: (error: unknown) => void
}): {
  engine: EditorEngine
  renderer: TestRenderer
  controls: TestControls
  scheduler: RenderScheduler
  container: HTMLDivElement
  transformControls: TestTransformControls
} {
  const renderer = new TestRenderer()
  const controls = new TestControls()
  const transformControls = new TestTransformControls()
  const scheduler = new RenderScheduler()
  const container = document.createElement('div')
  document.body.append(container)
  const engine = new EditorEngine({
    rendererFactory: () => renderer,
    controlsFactory: () => controls,
    transformControlsFactory: () => transformControls,
    raycasterFactory:
      options?.raycaster === undefined ? undefined : () => options.raycaster!,
    devicePixelRatio: () => options?.devicePixelRatio ?? 1,
    scheduleRender: scheduler.schedule,
    cancelRender: scheduler.cancel,
    diagnosticReporter: options?.diagnosticReporter,
  })

  engine.mount(container)
  scheduler.flush()
  return {
    engine,
    renderer,
    controls,
    scheduler,
    container,
    transformControls,
  }
}

describe('EditorEngine scene ownership and indexes', () => {
  it('can replace userData even if reading its current value throws', () => {
    const { engine } = mountedEngine()
    const root = new THREE.Group()
    engine.registerModel(importedModel(root, 'unreadable.glb'))
    const write = vi.fn()
    Object.defineProperty(root, 'userData', { configurable: true,
      get: () => { throw new Error('external getter failed') }, set: write })
    expect(engine.updateUserData(root.uuid as ObjectUuid, { repaired: true }).changed).toBe(true)
    expect(write).toHaveBeenCalledWith({ repaired: true })
    expect(engine.getHistoryState()).toEqual({ canUndo: false, canRedo: false })
    engine.dispose()
  })

  it('repairs invalid external metadata without retaining it or another model redo branch', () => {
    const { engine } = mountedEngine()
    const first = new THREE.Group()
    const second = new THREE.Group()
    engine.registerModel(importedModel(first, 'first.glb'))
    engine.registerModel(importedModel(second, 'second.glb'))
    engine.updateUserData(first.uuid as ObjectUuid, { nested: { value: 1 } })
    const change = engine.undo()
    expect(change).toEqual({ kind: 'user-data', modelId: engine.getOwningModelId(first.uuid as ObjectUuid), uuid: first.uuid })
    expect(change).not.toHaveProperty('before')
    expect(change).not.toHaveProperty('after')
    second.userData = { resource: new THREE.Texture() }
    expect(engine.updateUserData(second.uuid as ObjectUuid, { repaired: true }).changed).toBe(true)
    expect(engine.redo()).toBeNull()
    expect(second.userData).toEqual({ repaired: true })
    engine.dispose()
  })

  it('preserves history when a replay write fails and ignores throwing listeners', () => {
    const diagnostic = vi.fn()
    const { engine } = mountedEngine({ diagnosticReporter: diagnostic })
    const root = new THREE.Group()
    engine.registerModel(importedModel(root, 'listener-history.glb'))
    const uuid = root.uuid as ObjectUuid
    engine.updateUserData(uuid, { value: 1 })
    const value = root.userData
    Object.defineProperty(root, 'userData', { configurable: true, get: () => value, set: () => { throw new Error('readonly') } })
    expect(() => engine.undo()).toThrow('readonly')
    expect(engine.getHistoryState()).toEqual({ canUndo: true, canRedo: false })
    Object.defineProperty(root, 'userData', { configurable: true, writable: true, value })
    engine.subscribe(() => { throw new Error('observer') })
    expect(engine.undo()).not.toBeNull()
    expect(root.userData).toEqual({})
    expect(engine.redo()).not.toBeNull()
    expect(root.userData).toEqual({ value: 1 })
    expect(diagnostic).toHaveBeenCalled()
    engine.dispose()
  })

  it('bounds engine history and purges both stacks on remove, clear, and dispose', () => {
    const { engine } = mountedEngine()
    const first = new THREE.Group()
    const second = new THREE.Group()
    const firstId = engine.registerModel(importedModel(first, 'first.glb'))
    engine.registerModel(importedModel(second, 'second.glb'))
    for (let index = 1; index <= 105; index += 1) {
      engine.updateUserData(first.uuid as ObjectUuid, { index })
    }
    for (let index = 0; index < 100; index += 1) engine.undo()
    expect(engine.undo()).toBeNull()
    expect(first.userData).toEqual({ index: 5 })
    engine.redo()
    engine.removeModel(firstId)
    expect(engine.getHistoryState()).toEqual({ canUndo: false, canRedo: false })
    engine.updateUserData(second.uuid as ObjectUuid, { live: true })
    engine.clearModels()
    expect(engine.getHistoryState()).toEqual({ canUndo: false, canRedo: false })
    engine.dispose()
    expect(engine.undo()).toBeNull()
  })

  it('undoes metadata and branches without reusing exported content revisions', () => {
    const { engine } = mountedEngine()
    const root = new THREE.Group()
    root.userData = { value: 0 }
    const modelId = engine.registerModel(importedModel(root, 'history.glb'))
    const uuid = root.uuid as ObjectUuid
    engine.updateUserData(uuid, { value: 1 })
    engine.markExported(new Map([[modelId, 1]]))
    engine.updateUserData(uuid, { value: 2 })
    expect(engine.undo()?.uuid).toBe(uuid)
    expect(root.userData).toEqual({ value: 1 })
    expect(engine.getModel(modelId)?.contentRevision).toBe(1)
    expect(engine.redo()?.uuid).toBe(uuid)
    expect(root.userData).toEqual({ value: 2 })
    engine.undo()
    engine.updateUserData(uuid, { value: 3 })
    expect(engine.getModel(modelId)?.contentRevision).toBe(3)
    expect(engine.redo()).toBeNull()
    engine.markExported(new Map([[modelId, 2]]))
    expect(engine.getModel(modelId)?.exportedRevision).toBe(1)
    engine.dispose()
  })

  it('does not record no-ops, rejected writes, or rolled-back staged updates', () => {
    const { engine } = mountedEngine()
    const root = new THREE.Group()
    root.userData = { value: 0 }
    const modelId = engine.registerModel(importedModel(root, 'atomic-history.glb'))
    const uuid = root.uuid as ObjectUuid
    engine.updateUserData(uuid, { value: 0 })
    expect(() => engine.updateUserData(uuid, { value: NaN })).toThrow()
    const update = engine.stageUserDataUpdate(uuid, { value: 1 })
    update.rollback()
    expect(root.userData).toEqual({ value: 0 })
    expect(engine.getModel(modelId)?.contentRevision).toBe(0)
    expect(engine.getHistoryState()).toEqual({ canUndo: false, canRedo: false })
    engine.dispose()
  })

  it('records one entry per drag, restores reset transforms, and blocks history during a drag', () => {
    const { engine, transformControls } = mountedEngine()
    const root = new THREE.Group()
    const part = new THREE.Group()
    root.add(part)
    engine.registerModel(importedModel(root, 'transforms.glb'))
    engine.setSelection(part.uuid as ObjectUuid)
    for (const mode of ['translate', 'rotate', 'scale'] as const) {
      engine.setTransformMode(mode)
      transformControls.dispatch('mouseDown')
      part.position.x += 2
      part.rotation.z += 0.5
      part.scale.multiplyScalar(1.5)
      transformControls.dispatch('objectChange')
      expect(engine.undo()).toBeNull()
      transformControls.dispatch('mouseUp')
    }
    const changed = part.position.x
    expect(engine.resetSelectedTransform()).toBe(true)
    expect(part.position.x).toBe(0)
    engine.undo()
    expect(part.position.x).toBe(changed)
    for (let index = 0; index < 3; index += 1) engine.undo()
    expect(part.position.x).toBe(0)
    expect(part.scale.x).toBe(1)
    expect(part.rotation.z).toBeCloseTo(0)
    expect(engine.undo()).toBeNull()
    engine.dispose()
  })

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
    const listenerError = new Error('listener failed')
    const reporterError = new Error('reporter failed')
    const diagnosticReporter = vi.fn(() => {
      throw reporterError
    })
    const { engine } = mountedEngine({ diagnosticReporter })
    const received: EngineEvent[] = []
    engine.subscribe(() => {
      throw listenerError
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
    expect(diagnosticReporter).toHaveBeenCalledWith(listenerError)
    engine.dispose()
  })

  it('uses the global reportError function as the default diagnostic channel', () => {
    const diagnostic = new Error('default diagnostic')
    const globalReporter = vi.fn()
    vi.stubGlobal('reportError', globalReporter)

    try {
      const reportDiagnostic = createSafeDiagnosticReporter()

      expect(() => reportDiagnostic(diagnostic)).not.toThrow()
      expect(globalReporter).toHaveBeenCalledWith(diagnostic)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reports render scheduling failures after register and remove commits', () => {
    const diagnostics: unknown[] = []
    const { engine, scheduler } = mountedEngine({
      diagnosticReporter: (error) => diagnostics.push(error),
    })
    const tracked = oneGeometryResource()
    const root = new THREE.Group()
    const registerScheduleError = new Error(
      'register render scheduling failed',
    )
    scheduler.scheduleError = registerScheduleError

    let modelId: ModelId | undefined
    expect(() => {
      modelId = engine.registerModel(
        importedModel(root, 'scheduled.glb', tracked.resources),
      )
    }).not.toThrow()
    expect(modelId).toBeDefined()
    expect(engine.getModel(modelId!)).toBeDefined()
    expect(root.parent?.name).toBe(MODEL_ROOT_LAYER_NAME)
    expect(tracked.dispose).not.toHaveBeenCalled()
    expect(diagnostics).toEqual([registerScheduleError])

    const removeScheduleError = new Error(
      'remove render scheduling failed',
    )
    scheduler.scheduleError = removeScheduleError
    expect(() => engine.removeModel(modelId!)).not.toThrow()
    expect(engine.getModel(modelId!)).toBeUndefined()
    expect(root.parent).toBeNull()
    expect(tracked.dispose).toHaveBeenCalledTimes(1)
    expect(diagnostics).toEqual([
      registerScheduleError,
      removeScheduleError,
    ])

    expect(() => engine.dispose()).not.toThrow()
    expect(tracked.dispose).toHaveBeenCalledTimes(1)
  })

  it.each([
    'same-root',
    'owned-descendant',
    'overlapping-root',
  ] as const)(
    'rejects %s model identity overlap before editor mutation',
    (overlapKind) => {
      const { engine } = mountedEngine()
      const firstRoot = new THREE.Group()
      const firstChild = new THREE.Group()
      firstRoot.add(firstChild)
      const firstId = engine.registerModel(
        importedModel(firstRoot, 'first-owned.glb'),
      )
      const candidate =
        overlapKind === 'same-root'
          ? firstRoot
          : overlapKind === 'owned-descendant'
            ? firstChild
            : new THREE.Group()
      if (overlapKind === 'overlapping-root') {
        candidate.children.push(firstChild)
      }
      const candidateParent = candidate.parent
      const firstRootParent = firstRoot.parent
      const firstChildParent = firstChild.parent
      const tracked = oneGeometryResource()
      const iterateResources = vi.spyOn(
        tracked.resources.geometries,
        Symbol.iterator,
      )

      const thrown = captureThrown(() => {
        engine.registerModel(
          importedModel(
            candidate,
            `${overlapKind}.glb`,
            tracked.resources,
          ),
        )
      })

      expect(thrown).toBeInstanceOf(Error)
      expect((thrown as Error).message).toMatch(
        /already owned|identity overlap/i,
      )
      expect(iterateResources).not.toHaveBeenCalled()
      expect(engine.listModelIds()).toEqual([firstId])
      expect(engine.getOwningModelId(firstRoot.uuid as ObjectUuid)).toBe(
        firstId,
      )
      expect(
        engine.getOwningModelId(firstChild.uuid as ObjectUuid),
      ).toBe(firstId)
      expect(candidate.parent).toBe(candidateParent)
      expect(firstRoot.parent).toBe(firstRootParent)
      expect(firstChild.parent).toBe(firstChildParent)

      disposeCollectedModelResources(tracked.resources)
      expect(tracked.dispose).toHaveBeenCalledTimes(1)
      engine.dispose()
      expect(tracked.dispose).toHaveBeenCalledTimes(1)
    },
  )

  it.each(['duplicate', 'cycle'] as const)(
    'rejects an internal %s object identity before UUID or lease changes',
    (graphKind) => {
      const { engine } = mountedEngine()
      const root = new THREE.Group()
      const child = new THREE.Group()
      root.add(child)
      if (graphKind === 'duplicate') {
        root.children.push(child)
      } else {
        child.children.push(root)
      }
      const originalRootUuid = root.uuid
      const originalChildUuid = child.uuid
      const tracked = oneGeometryResource()
      const iterateResources = vi.spyOn(
        tracked.resources.geometries,
        Symbol.iterator,
      )

      const thrown = captureThrown(() => {
        engine.registerModel(
          importedModel(root, `${graphKind}.glb`, tracked.resources),
        )
      })

      expect(thrown).toBeInstanceOf(Error)
      expect((thrown as Error).message).toMatch(
        /duplicate|cycle|repeated object identity/i,
      )
      expect(iterateResources).not.toHaveBeenCalled()
      expect(root.uuid).toBe(originalRootUuid)
      expect(child.uuid).toBe(originalChildUuid)
      expect(root.parent).toBeNull()
      expect(engine.listModelIds()).toEqual([])

      disposeCollectedModelResources(tracked.resources)
      expect(tracked.dispose).toHaveBeenCalledTimes(1)
      engine.dispose()
      expect(tracked.dispose).toHaveBeenCalledTimes(1)
    },
  )

  it('releases object identity ownership when a model is removed', () => {
    const { engine } = mountedEngine()
    const root = new THREE.Group()
    const firstId = engine.registerModel(importedModel(root, 'first.glb'))

    engine.removeModel(firstId)
    let secondId: ModelId | undefined
    expect(() => {
      secondId = engine.registerModel(importedModel(root, 'second.glb'))
    }).not.toThrow()

    expect(secondId).toBeDefined()
    expect(secondId).not.toBe(firstId)
    expect(engine.getOwningModelId(root.uuid as ObjectUuid)).toBe(secondId)
    engine.dispose()
  })

  it('registers and removes a 10k-deep model graph without recursion', () => {
    const { engine } = mountedEngine()
    const root = new THREE.Group()
    let parent = root
    for (let index = 0; index < 10_000; index += 1) {
      const child = new THREE.Group()
      parent.children.push(child)
      child.parent = parent
      parent = child
    }

    let modelId: ModelId | undefined
    expect(() => {
      modelId = engine.registerModel(importedModel(root, 'deep.glb'))
    }).not.toThrow()
    expect(modelId).toBeDefined()
    expect(engine.listModelIds()).toEqual([modelId])

    expect(() => engine.removeModel(modelId!)).not.toThrow()
    expect(root.parent).toBeNull()
    expect(engine.listModelIds()).toEqual([])
    engine.dispose()
  })

  it('returns detached ModelView snapshots without resource leases', () => {
    const { engine } = mountedEngine()
    const root = new THREE.Group()
    const clip = new THREE.AnimationClip('idle', 1, [])
    const model = importedModel(root, 'view.glb')
    model.animations = [clip]
    model.statistics = {
      ...model.statistics,
      nodeCount: 4,
      meshCount: 2,
    }
    model.warnings = [
      {
        code: 'VIEW_WARNING',
        message: 'original warning',
        resourcePath: 'textures/original.png',
      },
    ]
    const modelId = engine.registerModel(model)

    const firstView = engine.getModel(modelId)
    const secondView = engine.getModel(modelId)
    const listedView = engine.listModels()[0]
    expect(firstView).toBeDefined()
    expect(firstView).not.toBe(secondView)
    expect(listedView).not.toBe(firstView)
    expect('resourceLease' in (firstView as object)).toBe(false)
    expect(firstView?.root).toBe(root)
    expect(firstView?.source).not.toBe(model.source)
    expect(firstView?.statistics).not.toBe(model.statistics)
    expect(firstView?.animations).not.toBe(model.animations)
    expect(firstView?.warnings).not.toBe(model.warnings)
    expect(firstView?.warnings[0]).not.toBe(model.warnings[0])

    firstView!.source.fileName = 'mutated.glb'
    firstView!.statistics.nodeCount = 999
    firstView!.animations.length = 0
    firstView!.warnings[0]!.message = 'mutated warning'
    const freshView = engine.getModel(modelId)
    expect(freshView?.source.fileName).toBe('view.glb')
    expect(freshView?.statistics.nodeCount).toBe(4)
    expect(freshView?.animations).toEqual([clip])
    expect(freshView?.warnings[0]?.message).toBe('original warning')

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
      ?.getObjectByName('editor-selection-helper') as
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
    const firstError = new Error('first model cleanup failed')
    const secondError = new Error('second model cleanup failed')
    first.dispose.mockImplementation(() => {
      throw firstError
    })
    second.dispose.mockImplementation(() => {
      throw secondError
    })
    const firstId = engine.registerModel(
      importedModel(firstRoot, 'first-error.glb', first.resources),
    )
    const secondId = engine.registerModel(
      importedModel(secondRoot, 'second-error.glb', second.resources),
    )

    const thrown = captureThrown(() => engine.clearModels())
    expect(thrown).toBeInstanceOf(AggregateError)
    expect((thrown as AggregateError).errors).toEqual([
      firstError,
      secondError,
    ])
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
      const helper = event.child as THREE.Box3Helper
      disposeGeometry = vi.spyOn(helper.geometry, 'dispose')
      disposeMaterial = vi.spyOn(helper.material as THREE.LineBasicMaterial, 'dispose')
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
    expect(
      helperLayer?.getObjectByName('editor-selection-helper'),
    ).toBeInstanceOf(THREE.Box3Helper)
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
    expect(
      helperLayer?.getObjectByName('editor-selection-helper'),
    ).toBeInstanceOf(THREE.Box3Helper)
    expect(root.children).toEqual(originalChildren)

    engine.setSelection(null)
    scheduler.flush()
    expect(
      helperLayer?.getObjectByName('editor-selection-helper'),
    ).toBeUndefined()

    engine.dispose()
  })
})

describe('EditorEngine part transforms', () => {
  it('transforms a point-cloud root and restores its imported origin through undo, redo, and reset', () => {
    const { engine, transformControls } = mountedEngine()
    const points = new THREE.Points(new THREE.BufferGeometry().setAttribute(
      'position', new THREE.Float32BufferAttribute([0, 0, 0, 0.125, 0.5, 1], 3),
    ), new THREE.PointsMaterial())
    points.position.set(500_000, 4_000_000, 125)
    points.userData = { sourceOrigin: [500_000, 4_000_000, 125], survey: 'A' }
    const metadata = JSON.stringify(points.userData)
    const modelId = engine.registerModel(importedModel(points, 'survey.pcd'))
    engine.setSelection(points.uuid as ObjectUuid)
    expect(transformControls.object).toBe(points)
    expect(engine.getTransformSelectionState().transformable).toBe(true)
    transformControls.dispatch('mouseDown')
    points.position.x += 12
    transformControls.dispatch('objectChange')
    transformControls.dispatch('mouseUp')
    expect(engine.getModel(modelId)?.contentRevision).toBe(1)
    expect(engine.undo()?.kind).toBe('transform')
    expect(points.position.toArray()).toEqual([500_000, 4_000_000, 125])
    expect(engine.redo()?.kind).toBe('transform')
    expect(points.position.x).toBe(500_012)
    expect(engine.resetSelectedTransform()).toBe(true)
    expect(points.position.toArray()).toEqual([500_000, 4_000_000, 125])
    expect(JSON.stringify(points.userData)).toBe(metadata)
    expect(points.geometry.getAttribute('position').getX(1)).toBe(0.125)
    engine.dispose()
    points.geometry.dispose()
    points.material.dispose()
  })

  it('owns grid, axes, and transform helpers outside model roots and attaches only eligible child parts', () => {
    const { engine, renderer, transformControls } = mountedEngine()
    const root = new THREE.Group()
    const group = new THREE.Group()
    const mesh = new THREE.Mesh()
    const skinnedGeometry = new THREE.BoxGeometry()
    const vertexCount = skinnedGeometry.getAttribute('position').count
    const skinIndices = new Uint16Array(vertexCount * 4)
    const skinWeights = new Float32Array(vertexCount * 4)
    for (let index = 0; index < vertexCount; index += 1) {
      skinWeights[index * 4] = 1
    }
    skinnedGeometry.setAttribute(
      'skinIndex',
      new THREE.Uint16BufferAttribute(skinIndices, 4),
    )
    skinnedGeometry.setAttribute(
      'skinWeight',
      new THREE.Float32BufferAttribute(skinWeights, 4),
    )
    const skinnedMesh = new THREE.SkinnedMesh(
      skinnedGeometry,
      new THREE.MeshBasicMaterial(),
    )
    const skinnedBone = new THREE.Bone()
    skinnedMesh.add(skinnedBone)
    skinnedMesh.bind(new THREE.Skeleton([skinnedBone]))
    const bone = new THREE.Bone()
    const camera = new THREE.PerspectiveCamera()
    const light = new THREE.PointLight()
    const line = new THREE.Line()
    const points = new THREE.Points(new THREE.BufferGeometry().setAttribute(
      'position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 1, 1], 3),
    ), new THREE.PointsMaterial())
    root.add(group, mesh, skinnedMesh, bone, camera, light, line, points)
    const originalChildren = [...root.children]
    engine.registerModel(importedModel(root, 'parts.glb'))

    const scene = renderer.renderedScenes.at(-1)
    const helperLayer = scene?.getObjectByName(EDITOR_HELPER_LAYER_NAME)
    expect(
      helperLayer?.getObjectByName('editor-grid-helper'),
    ).toBeInstanceOf(THREE.GridHelper)
    expect(
      helperLayer?.getObjectByName('editor-axes-helper'),
    ).toBeInstanceOf(THREE.AxesHelper)
    expect(
      helperLayer?.getObjectByName('editor-transform-controls'),
    ).toBe(transformControls.helper)

    for (const object of [root, bone, camera, light, line]) {
      engine.setSelection(object.uuid as ObjectUuid)
      expect(transformControls.object).toBeUndefined()
      expect(engine.getTransformSelectionState()).toEqual({
        transformable: false,
        resettable: false,
      })
    }

    for (const object of [group, mesh, skinnedMesh, points]) {
      engine.setSelection(object.uuid as ObjectUuid)
      expect(transformControls.object).toBe(object)
      expect(engine.getTransformSelectionState()).toEqual({
        transformable: true,
        resettable: false,
      })
    }

    expect(root.children).toEqual(originalChildren)
    expect(root.getObjectByName('editor-grid-helper')).toBeUndefined()
    expect(root.getObjectByName('editor-axes-helper')).toBeUndefined()
    expect(root.getObjectByName('editor-transform-controls')).toBeUndefined()
    engine.dispose()
  })

  it('previews a drag live, commits one model revision on mouse up, and suppresses the gizmo click', () => {
    const root = new THREE.Group()
    const selected = new THREE.Mesh()
    const raycastTarget = new THREE.Mesh()
    root.add(selected, raycastTarget)
    const raycaster: RaycasterPort = {
      setFromCamera: () => undefined,
      intersectObjects: () => [{ object: raycastTarget }],
    }
    const {
      engine,
      controls,
      scheduler,
      transformControls,
    } = mountedEngine({ raycaster })
    const modelId = engine.registerModel(importedModel(root, 'drag.glb'))
    engine.resize(100, 100)
    engine.setSelection(selected.uuid as ObjectUuid)
    const events: EngineEvent[] = []
    engine.subscribe((event) => events.push(event))

    engine.setTransformMode('rotate')
    expect(engine.getTransformMode()).toBe('rotate')
    expect(transformControls.mode).toBe('rotate')

    transformControls.dispatch('mouseDown')
    transformControls.dispatch('dragging-changed', { value: true })
    expect(controls.enabled).toBe(false)
    selected.position.set(3, 2, 1)
    transformControls.dispatch('objectChange')
    scheduler.flush()
    expect(selected.position.toArray()).toEqual([3, 2, 1])
    expect(engine.getModel(modelId)?.contentRevision).toBe(0)

    transformControls.dispatch('mouseUp')
    transformControls.dispatch('dragging-changed', { value: false })
    expect(controls.enabled).toBe(true)
    expect(engine.getModel(modelId)?.contentRevision).toBe(1)
    expect(
      events.filter((event) => event.type === 'object-transformed'),
    ).toEqual([
      {
        type: 'object-transformed',
        uuid: selected.uuid,
        modelId,
        contentRevision: 1,
      },
    ])
    expect(engine.getTransformSelectionState()).toEqual({
      transformable: true,
      resettable: true,
    })

    expect(engine.pick(50, 50)).toBe(selected.uuid)
    expect(engine.pick(50, 50)).toBe(raycastTarget.uuid)
    engine.dispose()
  })

  it('restores the imported local transform once and detaches across disable, removal, and disposal', () => {
    const { engine, controls, transformControls } = mountedEngine()
    const root = new THREE.Group()
    const part = new THREE.Group()
    part.position.set(1, 2, 3)
    part.rotation.set(0.1, 0.2, 0.3)
    part.scale.set(2, 3, 4)
    root.add(part)
    const originalPosition = part.position.clone()
    const originalQuaternion = part.quaternion.clone()
    const originalScale = part.scale.clone()
    const modelId = engine.registerModel(importedModel(root, 'reset.glb'))
    engine.setSelection(part.uuid as ObjectUuid)

    engine.setTransformInteractionEnabled(false)
    expect(transformControls.enabled).toBe(false)
    expect(transformControls.object).toBeUndefined()
    expect(engine.resetSelectedTransform()).toBe(false)
    engine.setTransformInteractionEnabled(true)
    expect(transformControls.object).toBe(part)

    transformControls.dispatch('mouseDown')
    part.position.set(9, 8, 7)
    part.quaternion.identity()
    part.scale.setScalar(0.5)
    transformControls.dispatch('mouseUp')
    expect(engine.getModel(modelId)?.contentRevision).toBe(1)

    expect(engine.resetSelectedTransform()).toBe(true)
    expect(part.position.equals(originalPosition)).toBe(true)
    expect(part.quaternion.equals(originalQuaternion)).toBe(true)
    expect(part.scale.equals(originalScale)).toBe(true)
    expect(engine.getModel(modelId)?.contentRevision).toBe(2)
    expect(engine.resetSelectedTransform()).toBe(false)
    expect(engine.getModel(modelId)?.contentRevision).toBe(2)

    engine.removeModel(modelId)
    expect(transformControls.object).toBeUndefined()
    expect(engine.getTransformSelectionState()).toEqual({
      transformable: false,
      resettable: false,
    })
    engine.dispose()
    expect(transformControls.disposeCount).toBe(1)
    expect(transformControls.helper.parent).toBeNull()
    expect(controls.enabled).toBe(true)
  })
})

describe('EditorEngine viewport lifecycle', () => {
  it('configures a lit, color-managed viewport for PBR model materials', () => {
    const { engine, renderer } = mountedEngine()
    const scene = renderer.renderedScenes.at(-1)

    expect(renderer.outputColorSpace).toBe(THREE.SRGBColorSpace)
    expect(renderer.toneMapping).toBe(THREE.ACESFilmicToneMapping)
    expect(renderer.toneMappingExposure).toBeGreaterThan(0)
    expect(scene?.background).toBeInstanceOf(THREE.Color)
    expect((scene?.background as THREE.Color).getHex()).not.toBe(0x000000)

    const hemisphereLights = scene?.children.filter(
      (object): object is THREE.HemisphereLight =>
        object instanceof THREE.HemisphereLight,
    )
    const directionalLights = scene?.children.filter(
      (object): object is THREE.DirectionalLight =>
        object instanceof THREE.DirectionalLight,
    )

    expect(hemisphereLights).toHaveLength(1)
    expect(hemisphereLights?.[0]?.intensity).toBeGreaterThan(0)
    expect(directionalLights).toHaveLength(1)
    expect(directionalLights?.[0]?.intensity).toBeGreaterThan(0)
    expect(directionalLights?.[0]?.position.length()).toBeGreaterThan(0)

    engine.dispose()
  })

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

  it('refreshes display scale even when CSS dimensions stay the same', () => {
    const options = { devicePixelRatio: 1 }
    const { engine, renderer, scheduler } = mountedEngine(options)
    engine.resize(750, 721)
    expect(renderer.pixelRatios.at(-1)).toBe(1.5)
    options.devicePixelRatio = 2
    engine.resize(750, 721)
    expect(renderer.pixelRatios.at(-1)).toBe(2)
    options.devicePixelRatio = 1
    engine.resize(750, 721)
    expect(renderer.pixelRatios.at(-1)).toBe(1.5)
    engine.resize(NaN, 721)
    expect(renderer.sizes.at(-1)).toEqual([750, 721])
    expect(scheduler.size).toBe(1)
    engine.dispose()
  })

  it('resizes native drawing buffers atomically within budget and restores context settings', () => {
    const renderer = new TestRenderer()
    const atomicResize = vi.fn<(width: number, height: number, ratio: number) => void>()
    const container = document.createElement('div')
    container.style.cssText = 'width: 750px; height: 721px'
    document.body.append(container)
    const engine = new EditorEngine({
      rendererFactory: () => Object.assign(renderer, { setDrawingBufferSize: atomicResize }),
      controlsFactory: () => new TestControls(),
      devicePixelRatio: () => 2,
    })
    engine.mount(container)
    engine.resize(7680, 4320)
    engine.resize(750, 721)
    for (const [width, height, ratio] of atomicResize.mock.calls) {
      expect(Math.floor(width * ratio) * Math.floor(height * ratio)).toBeLessThanOrEqual(8_000_000)
    }
    expect(renderer.pixelRatios).toHaveLength(0)
    expect(renderer.sizes).toHaveLength(0)
    const allocations = atomicResize.mock.calls.length
    renderer.outputColorSpace = THREE.NoColorSpace
    renderer.domElement.dispatchEvent(new Event('webglcontextrestored'))
    expect(atomicResize).toHaveBeenCalledTimes(allocations + 1)
    expect(atomicResize).toHaveBeenLastCalledWith(750, 721, 2)
    expect(renderer.outputColorSpace).toBe(THREE.SRGBColorSpace)
    engine.dispose()
    container.remove()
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
    const firstModelError = new Error('first model disposal failed')
    const secondModelError = new Error('second model disposal failed')
    first.dispose.mockImplementation(() => {
      throw firstModelError
    })
    second.dispose.mockImplementation(() => {
      throw secondModelError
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
      ?.getObjectByName('editor-selection-helper') as
      | THREE.LineSegments<THREE.BufferGeometry, THREE.Material>
      | undefined
    expect(helper).toBeDefined()
    const helperGeometryError = new Error('helper disposal failed')
    const helperMaterialError = new Error(
      'helper material disposal failed',
    )
    const disposeHelperGeometry = vi
      .spyOn(helper!.geometry, 'dispose')
      .mockImplementation(() => {
        throw helperGeometryError
      })
    const disposeHelperMaterial = vi
      .spyOn(helper!.material, 'dispose')
      .mockImplementation(() => {
        throw helperMaterialError
      })
    const controlsError = new Error('controls disposal failed')
    const rendererError = new Error('renderer disposal failed')
    controls.disposeError = controlsError
    renderer.disposeError = rendererError
    const received: EngineEvent[] = []
    engine.subscribe((event) => received.push(event))

    const thrown = captureThrown(() => engine.dispose())
    expect(thrown).toBeInstanceOf(AggregateError)
    expect((thrown as AggregateError).errors).toEqual([
      helperGeometryError,
      helperMaterialError,
      firstModelError,
      secondModelError,
      controlsError,
      rendererError,
    ])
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
    expect(renderer.pixelRatios).toEqual([1.5])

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
