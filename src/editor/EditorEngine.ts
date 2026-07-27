import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'

import {
  EngineEventDispatcher,
  type EngineEventListener,
} from '@/editor/events'
import { ResourceRegistry } from '@/editor/ResourceRegistry'
import {
  SelectionController,
  type RaycasterPort,
} from '@/editor/SelectionController'
import type {
  EditorWarning,
  ImportedModel,
  ModelId,
  ModelRecord,
  ObjectUuid,
  UserDataUpdateResult,
} from '@/types/editor'
import type { JsonObject } from '@/types/json'
import { userDataCodec } from '@/utils/userDataCodec'

export type { RaycasterPort } from '@/editor/SelectionController'

export const MODEL_ROOT_LAYER_NAME = 'editor-model-root-layer'
export const EDITOR_HELPER_LAYER_NAME = 'editor-helper-layer'

const MODEL_LAYER = 0
const HELPER_LAYER = 1

export interface RendererPort {
  readonly domElement: HTMLCanvasElement
  setPixelRatio(value: number): void
  setSize(width: number, height: number): void
  render(scene: THREE.Scene, camera: THREE.Camera): void
  dispose(): void
}

export interface ControlsPort {
  readonly target: THREE.Vector3
  addEventListener(type: 'change', listener: () => void): void
  removeEventListener(type: 'change', listener: () => void): void
  update(): void
  dispose(): void
}

export interface EditorEngineOptions {
  rendererFactory?: () => RendererPort
  controlsFactory?: (
    camera: THREE.Camera,
    domElement: HTMLElement,
  ) => ControlsPort
  raycasterFactory?: () => RaycasterPort
  devicePixelRatio?: () => number
  scheduleRender?: (callback: FrameRequestCallback) => number
  cancelRender?: (id: number) => void
}

function createDefaultRenderer(): RendererPort {
  return new THREE.WebGLRenderer({ antialias: true })
}

function createDefaultControls(
  camera: THREE.Camera,
  domElement: HTMLElement,
): ControlsPort {
  const controls = new OrbitControls(camera, domElement)
  return {
    target: controls.target,
    addEventListener: (_type, listener) => {
      controls.addEventListener('change', listener)
    },
    removeEventListener: (_type, listener) => {
      controls.removeEventListener('change', listener)
    },
    update: () => {
      controls.update()
    },
    dispose: () => {
      controls.dispose()
    },
  }
}

function defaultDevicePixelRatio(): number {
  return globalThis.devicePixelRatio ?? 1
}

function defaultScheduleRender(callback: FrameRequestCallback): number {
  return globalThis.requestAnimationFrame(callback)
}

function defaultCancelRender(id: number): void {
  globalThis.cancelAnimationFrame(id)
}

function modelIdForOrdinal(instanceOrdinal: number): ModelId {
  return `model-${instanceOrdinal}-${THREE.MathUtils.generateUUID()}` as ModelId
}

function objectUuid(object: THREE.Object3D): ObjectUuid {
  return object.uuid as ObjectUuid
}

export class EditorEngine {
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.PerspectiveCamera(50, 1, 0.01, 10_000)
  private readonly modelLayer = new THREE.Group()
  private readonly helperLayer = new THREE.Group()
  private readonly models = new Map<ModelId, ModelRecord>()
  private readonly objects = new Map<ObjectUuid, THREE.Object3D>()
  private readonly objectModels = new Map<ObjectUuid, ModelId>()
  private readonly events = new EngineEventDispatcher()
  private readonly resources = new ResourceRegistry()
  private readonly selection: SelectionController
  private readonly rendererFactory: () => RendererPort
  private readonly controlsFactory: (
    camera: THREE.Camera,
    domElement: HTMLElement,
  ) => ControlsPort
  private readonly devicePixelRatio: () => number
  private readonly scheduleRender: (callback: FrameRequestCallback) => number
  private readonly cancelRender: (id: number) => void
  private renderer: RendererPort | undefined
  private controls: ControlsPort | undefined
  private container: HTMLElement | undefined
  private frameRequestId: number | undefined
  private renderQueued = false
  private nextInstanceOrdinal = 1
  private disposed = false

  private readonly handleControlsChange = (): void => {
    this.requestRender()
  }

  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault()
    this.events.emit({ type: 'webgl-context-lost' })
  }

  private readonly handleContextRestored = (): void => {
    this.events.emit({ type: 'webgl-context-restored' })
    this.requestRender()
  }

  constructor(options: EditorEngineOptions = {}) {
    this.rendererFactory = options.rendererFactory ?? createDefaultRenderer
    this.controlsFactory = options.controlsFactory ?? createDefaultControls
    this.devicePixelRatio =
      options.devicePixelRatio ?? defaultDevicePixelRatio
    this.scheduleRender = options.scheduleRender ?? defaultScheduleRender
    this.cancelRender = options.cancelRender ?? defaultCancelRender

    this.modelLayer.name = MODEL_ROOT_LAYER_NAME
    this.modelLayer.layers.set(MODEL_LAYER)
    this.helperLayer.name = EDITOR_HELPER_LAYER_NAME
    this.helperLayer.layers.set(HELPER_LAYER)
    this.scene.add(this.modelLayer, this.helperLayer)
    this.camera.position.set(0, 0, 5)
    this.camera.lookAt(0, 0, 0)
    this.camera.layers.enable(HELPER_LAYER)

    this.selection = new SelectionController({
      camera: this.camera,
      helperLayer: this.helperLayer,
      listModelRoots: () =>
        [...this.models.values()].map((record) => record.root),
      resolveObject: (uuid) => this.objects.get(uuid),
      getViewportRect: () => this.renderer?.domElement.getBoundingClientRect(),
      onSelectionRendered: (uuid) => {
        this.events.emit({ type: 'selection-rendered', uuid })
      },
      requestRender: () => this.requestRender(),
      raycaster: options.raycasterFactory?.(),
    })
  }

  mount(container: HTMLElement): void {
    this.assertActive()

    if (this.container === container && this.renderer !== undefined) {
      return
    }

    if (this.renderer === undefined) {
      this.renderer = this.rendererFactory()
      this.renderer.setPixelRatio(Math.min(this.devicePixelRatio(), 2))
      this.renderer.domElement.addEventListener(
        'webglcontextlost',
        this.handleContextLost,
      )
      this.renderer.domElement.addEventListener(
        'webglcontextrestored',
        this.handleContextRestored,
      )
    }

    if (this.controls === undefined) {
      this.controls = this.controlsFactory(
        this.camera,
        this.renderer.domElement,
      )
      this.controls.addEventListener('change', this.handleControlsChange)
    }

    this.container = container
    container.append(this.renderer.domElement)
    this.resize(container.clientWidth, container.clientHeight)
    this.requestRender()
  }

  resize(width: number, height: number): void {
    if (this.disposed || width <= 0 || height <= 0) {
      return
    }

    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    this.renderer?.setSize(width, height)
    this.requestRender()
  }

  registerModel(model: ImportedModel): ModelId {
    this.assertActive()

    const instanceOrdinal = this.nextInstanceOrdinal
    this.nextInstanceOrdinal += 1
    const modelId = modelIdForOrdinal(instanceOrdinal)
    const lease = this.resources.acquire(model.resources)
    const conflictWarnings: EditorWarning[] = []

    try {
      this.indexModelObjects(model.root, modelId, conflictWarnings)
      this.modelLayer.add(model.root)

      const record: ModelRecord = {
        modelId,
        instanceOrdinal,
        source: model.source,
        root: model.root,
        animations: [...model.animations],
        statistics: model.statistics,
        warnings: [...model.warnings, ...conflictWarnings],
        resourceLease: lease,
        contentRevision: 0,
        exportedRevision: 0,
      }
      this.models.set(modelId, record)
    } catch (error: unknown) {
      lease.release()
      this.removeObjectIndexes(model.root)
      throw error
    }

    this.events.emit({ type: 'model-added', modelId })
    this.requestRender()
    return modelId
  }

  removeModel(modelId: ModelId): void {
    const record = this.models.get(modelId)
    if (record === undefined) {
      return
    }

    const selectedUuid = this.selection.getSelection()
    if (
      selectedUuid !== null &&
      this.objectModels.get(selectedUuid) === modelId
    ) {
      this.selection.setSelection(null)
    }

    record.root.removeFromParent()
    this.removeObjectIndexes(record.root)
    this.models.delete(modelId)
    record.resourceLease.release()
    this.events.emit({ type: 'model-removed', modelId })
    this.requestRender()
  }

  clearModels(): void {
    for (const modelId of [...this.models.keys()]) {
      this.removeModel(modelId)
    }
  }

  getObject(uuid: ObjectUuid): THREE.Object3D | undefined {
    return this.objects.get(uuid)
  }

  getModel(modelId: ModelId): Readonly<ModelRecord> | undefined {
    return this.models.get(modelId)
  }

  getOwningModelId(uuid: ObjectUuid): ModelId | undefined {
    return this.objectModels.get(uuid)
  }

  listModelIds(): readonly ModelId[] {
    return [...this.models.keys()]
  }

  listModels(): readonly Readonly<ModelRecord>[] {
    return [...this.models.values()]
  }

  updateUserData(
    uuid: ObjectUuid,
    value: JsonObject,
  ): UserDataUpdateResult {
    this.assertActive()

    const object = this.objects.get(uuid)
    const modelId = this.objectModels.get(uuid)
    if (object === undefined || modelId === undefined) {
      throw new Error(`Unknown editor object UUID: ${uuid}`)
    }

    const record = this.models.get(modelId)
    if (record === undefined) {
      throw new Error(`Missing owning model for object UUID: ${uuid}`)
    }

    const normalized = userDataCodec.normalize(value)
    let unchanged: boolean
    try {
      unchanged = userDataCodec.equals(
        userDataCodec.normalize(object.userData),
        normalized,
      )
    } catch {
      unchanged = false
    }

    if (!unchanged) {
      object.userData = normalized
      record.contentRevision += 1
      this.requestRender()
    }

    return {
      changed: !unchanged,
      modelId,
      contentRevision: record.contentRevision,
    }
  }

  markExported(revisions: ReadonlyMap<ModelId, number>): void {
    for (const [modelId, snapshotRevision] of revisions) {
      const record = this.models.get(modelId)
      if (
        record !== undefined &&
        record.contentRevision === snapshotRevision
      ) {
        record.exportedRevision = snapshotRevision
      }
    }
  }

  pick(clientX: number, clientY: number): ObjectUuid | null {
    return this.selection.pick(clientX, clientY)
  }

  setSelection(uuid: ObjectUuid | null): void {
    this.selection.setSelection(uuid)
  }

  frameAll(): void {
    this.frameObjects([...this.models.values()].map((record) => record.root))
  }

  frameModel(modelId: ModelId): void {
    const record = this.models.get(modelId)
    if (record !== undefined) {
      this.frameObjects([record.root])
    }
  }

  requestRender(): void {
    if (this.disposed || this.renderQueued) {
      return
    }

    this.renderQueued = true
    const requestId = this.scheduleRender(() => {
      this.frameRequestId = undefined
      this.renderQueued = false
      if (this.disposed || this.renderer === undefined) {
        return
      }

      this.selection.update()
      this.scene.updateMatrixWorld(true)
      this.renderer.render(this.scene, this.camera)
    })
    if (this.renderQueued) {
      this.frameRequestId = requestId
    }
  }

  subscribe(listener: EngineEventListener): () => void {
    return this.events.subscribe(listener)
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true

    if (this.frameRequestId !== undefined) {
      this.cancelRender(this.frameRequestId)
      this.frameRequestId = undefined
    }
    this.renderQueued = false
    this.selection.dispose()
    this.clearModels()
    this.resources.dispose()

    if (this.controls !== undefined) {
      this.controls.removeEventListener(
        'change',
        this.handleControlsChange,
      )
      this.controls.dispose()
      this.controls = undefined
    }

    if (this.renderer !== undefined) {
      this.renderer.domElement.removeEventListener(
        'webglcontextlost',
        this.handleContextLost,
      )
      this.renderer.domElement.removeEventListener(
        'webglcontextrestored',
        this.handleContextRestored,
      )
      this.renderer.domElement.remove()
      this.renderer.dispose()
      this.renderer = undefined
    }

    this.container = undefined
    this.scene.clear()
    this.events.clear()
  }

  private assertActive(): void {
    if (this.disposed) {
      throw new Error('EditorEngine has been disposed.')
    }
  }

  private indexModelObjects(
    root: THREE.Object3D,
    modelId: ModelId,
    warnings: EditorWarning[],
  ): void {
    const reservedUuids = new Set<string>(this.objects.keys())

    const visit = (
      object: THREE.Object3D,
      regenerateWithAncestor: boolean,
    ): void => {
      const previousUuid = object.uuid
      const hasConflict =
        !regenerateWithAncestor && reservedUuids.has(previousUuid)
      const regenerate = regenerateWithAncestor || hasConflict

      if (regenerate) {
        do {
          object.uuid = THREE.MathUtils.generateUUID()
        } while (reservedUuids.has(object.uuid))
      }

      if (hasConflict) {
        warnings.push({
          code: 'OBJECT_UUID_CONFLICT',
          message:
            `Runtime UUID conflict for ${previousUuid}; reassigned the ` +
            'conflicting object and its descendants.',
          modelId,
          objectUuid: objectUuid(object),
        })
      }

      const uuid = objectUuid(object)
      reservedUuids.add(uuid)
      this.objects.set(uuid, object)
      this.objectModels.set(uuid, modelId)

      for (const child of object.children) {
        visit(child, regenerate)
      }
    }

    visit(root, false)
  }

  private removeObjectIndexes(root: THREE.Object3D): void {
    root.traverse((object) => {
      const uuid = objectUuid(object)
      if (this.objects.get(uuid) === object) {
        this.objects.delete(uuid)
        this.objectModels.delete(uuid)
      }
    })
  }

  private frameObjects(objects: readonly THREE.Object3D[]): void {
    if (objects.length === 0) {
      return
    }

    const bounds = new THREE.Box3()
    for (const object of objects) {
      object.updateWorldMatrix(true, true)
      bounds.expandByObject(object, true)
    }
    if (bounds.isEmpty()) {
      return
    }

    const center = bounds.getCenter(new THREE.Vector3())
    const size = bounds.getSize(new THREE.Vector3())
    const largestDimension = Math.max(size.x, size.y, size.z)
    const halfFov = THREE.MathUtils.degToRad(this.camera.fov / 2)
    const distance =
      largestDimension === 0
        ? 1
        : (largestDimension / (2 * Math.tan(halfFov))) * 1.25
    const direction = this.camera.position.clone().sub(center)
    if (direction.lengthSq() === 0) {
      direction.set(0, 0, 1)
    }
    direction.normalize()

    this.camera.position.copy(center).addScaledVector(direction, distance)
    this.camera.near = Math.max(distance / 100, 0.01)
    this.camera.far = Math.max(distance * 100, 1_000)
    this.camera.updateProjectionMatrix()
    this.controls?.target.copy(center)
    this.controls?.update()
    this.camera.lookAt(center)
    this.requestRender()
  }
}
