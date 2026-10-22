import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { TransformControls } from 'three/addons/controls/TransformControls.js'
import type { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'

import { runCleanupActions } from '@/editor/cleanup'
import { EditorHistory, type EditorHistoryEntry, type HistoryDirection } from '@/editor/EditorHistory'
import { ModelVersionStore, type ModelVersion } from '@/editor/ModelVersionStore'
import { OptimizationPreview, type OptimizationView, type OptimizationDisplay } from '@/editor/OptimizationPreview'
import { DEFAULT_MAX_VIEWPORT_DIMENSION, viewportPixelRatio } from '@/editor/viewportResolution'
import { installPointCloudAppearance, type PointCloudAppearanceLease } from '@/editor/pointCloudAppearance'
import {
  createSafeDiagnosticReporter,
  EngineEventDispatcher,
  type EngineDiagnosticReporter,
  type EngineEventListener,
} from '@/editor/events'
import { ResourceRegistry } from '@/editor/ResourceRegistry'
import {
  SelectionController,
  type RaycasterPort,
} from '@/editor/SelectionController'
import {
  captureObjectTransform,
  applyObjectTransform,
  TransformController,
  type ObjectTransformSnapshot,
  type TransformControlsEvent,
  type TransformControlsEventType,
  type TransformControlsPort,
} from '@/editor/TransformController'
import type {
  EditorWarning,
  HistoryState,
  ImportedModel,
  ModelId,
  ModelRecord,
  ModelView,
  ObjectUuid,
  TransformMode,
  TransformSelectionState,
  UserDataUpdateResult,
} from '@/types/editor'
import type { JsonObject } from '@/types/json'
import { userDataCodec } from '@/utils/userDataCodec'
import { collectModelResources } from '@/utils/modelStatistics'

export type { RaycasterPort } from '@/editor/SelectionController'

export type HistoryChange = Pick<EditorHistoryEntry, 'kind' | 'modelId' | 'uuid'>

export const MODEL_ROOT_LAYER_NAME = 'editor-model-root-layer'
export const EDITOR_HELPER_LAYER_NAME = 'editor-helper-layer'
export const EDITOR_GRID_HELPER_NAME = 'editor-grid-helper'
export const EDITOR_AXES_HELPER_NAME = 'editor-axes-helper'

const MODEL_LAYER = 0
const HELPER_LAYER = 1
const VIEWPORT_BACKGROUND = 0x242927
const HEMISPHERE_SKY_COLOR = 0xddeeff
const HEMISPHERE_GROUND_COLOR = 0x253541
const HEMISPHERE_INTENSITY = 1.6
const KEY_LIGHT_COLOR = 0xffffff
const KEY_LIGHT_INTENSITY = 2.4
const TONE_MAPPING_EXPOSURE = 1.1
const GRID_SIZE = 20
const GRID_DIVISIONS = 20
const AXES_SIZE = 2

export interface RendererPort {
  readonly domElement: HTMLCanvasElement
  outputColorSpace: string
  toneMapping: THREE.ToneMapping
  toneMappingExposure: number
  setPixelRatio(value: number): void
  setSize(width: number, height: number): void
  setDrawingBufferSize?(width: number, height: number, pixelRatio: number): void
  render(scene: THREE.Scene, camera: THREE.Camera): void
  setViewport?(x: number, y: number, width: number, height: number): void
  setScissor?(x: number, y: number, width: number, height: number): void
  setScissorTest?(enabled: boolean): void
  dispose(): void
}

export interface ControlsPort {
  readonly target: THREE.Vector3
  enabled: boolean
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
  transformControlsFactory?: (
    camera: THREE.Camera,
    domElement: HTMLElement,
  ) => TransformControlsPort
  raycasterFactory?: () => RaycasterPort
  devicePixelRatio?: () => number
  scheduleRender?: (callback: FrameRequestCallback) => number
  cancelRender?: (id: number) => void
  diagnosticReporter?: EngineDiagnosticReporter
  optimizationHistoryByteBudget?: number
}

function createDefaultRenderer(): RendererPort {
  return new THREE.WebGLRenderer({ antialias: true })
}

function configureRenderer(renderer: RendererPort): void {
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = TONE_MAPPING_EXPOSURE
}

function maxViewportDimension(renderer: RendererPort): number {
  if (!(renderer instanceof THREE.WebGLRenderer)) return DEFAULT_MAX_VIEWPORT_DIMENSION
  const gl = renderer.getContext()
  const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array
  return Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number, viewport[0]!, viewport[1]!)
}

function createDefaultControls(
  camera: THREE.Camera,
  domElement: HTMLElement,
): ControlsPort {
  const controls = new OrbitControls(camera, domElement)
  return {
    target: controls.target,
    get enabled() {
      return controls.enabled
    },
    set enabled(value: boolean) {
      controls.enabled = value
    },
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

interface NativeTransformControlsEventAdapter {
  addEventListener(
    type: TransformControlsEventType,
    listener: (event: TransformControlsEvent) => void,
  ): void
  removeEventListener(
    type: TransformControlsEventType,
    listener: (event: TransformControlsEvent) => void,
  ): void
  readonly object?: THREE.Object3D
}

function createDefaultTransformControls(
  camera: THREE.Camera,
  domElement: HTMLElement,
): TransformControlsPort {
  const controls = new TransformControls(camera, domElement)
  const eventAdapter =
    controls as unknown as NativeTransformControlsEventAdapter
  const port: TransformControlsPort = {
    get enabled() {
      return controls.enabled
    },
    set enabled(value: boolean) {
      controls.enabled = value
    },
    get dragging() {
      return controls.dragging
    },
    get object() {
      return eventAdapter.object
    },
    addEventListener: (type, listener) => {
      eventAdapter.addEventListener(type, listener)
    },
    removeEventListener: (type, listener) => {
      eventAdapter.removeEventListener(type, listener)
    },
    attach: (object) => {
      controls.attach(object)
      return port
    },
    detach: () => {
      controls.detach()
      return port
    },
    setMode: (mode) => {
      controls.setMode(mode)
    },
    getHelper: () => controls.getHelper(),
    dispose: () => {
      controls.dispose()
    },
  }
  return port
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

interface PreparedObjectIndex {
  readonly object: THREE.Object3D
  readonly previousUuid: string
  readonly uuid: ObjectUuid
}

interface PreparedModelIndexes {
  readonly entries: readonly PreparedObjectIndex[]
  readonly warnings: readonly EditorWarning[]
}

function copyModelSource(
  source: ImportedModel['source'],
): ImportedModel['source'] {
  return {
    batchId: source.batchId,
    fileName: source.fileName,
    virtualPath: source.virtualPath,
    format: source.format,
    byteLength: source.byteLength,
    ...(source.gltfExtensions === undefined ? {} : { gltfExtensions: [...source.gltfExtensions] }),
    ...(source.units === undefined ? {} : { units: { ...source.units } }),
  }
}

function copyModelStatistics(
  statistics: ImportedModel['statistics'],
): ImportedModel['statistics'] {
  return {
    nodeCount: statistics.nodeCount,
    meshCount: statistics.meshCount,
    triangleCount: statistics.triangleCount,
    pointCount: statistics.pointCount,
    materialCount: statistics.materialCount,
    textureCount: statistics.textureCount,
    animationCount: statistics.animationCount,
  }
}

function copyWarning(warning: EditorWarning): EditorWarning {
  return {
    code: warning.code,
    message: warning.message,
    modelId: warning.modelId,
    objectUuid: warning.objectUuid,
    queueItemId: warning.queueItemId,
    resourcePath: warning.resourcePath,
  }
}

function toModelView(record: ModelRecord): ModelView {
  return {
    modelId: record.modelId,
    instanceOrdinal: record.instanceOrdinal,
    source: copyModelSource(record.source),
    root: record.root,
    animations: [...record.animations],
    statistics: copyModelStatistics(record.statistics),
    warnings: record.warnings.map(copyWarning),
    contentRevision: record.contentRevision,
    exportedRevision: record.exportedRevision,
  }
}

function disposeLineHelper(
  helper: THREE.GridHelper | THREE.AxesHelper,
): void {
  helper.removeFromParent()
  helper.geometry.dispose()
  const materials = Array.isArray(helper.material)
    ? helper.material
    : [helper.material]
  for (const material of materials) {
    material.dispose()
  }
}

export class EditorEngine {
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.PerspectiveCamera(50, 1, 0.01, 10_000)
  private readonly modelLayer = new THREE.Group()
  private readonly helperLayer = new THREE.Group()
  private readonly gridHelper = new THREE.GridHelper(
    GRID_SIZE,
    GRID_DIVISIONS,
    0x7a8980,
    0x52635a,
  )
  private readonly axesHelper = new THREE.AxesHelper(AXES_SIZE)
  private readonly models = new Map<ModelId, ModelRecord>()
  private readonly history: EditorHistory
  private readonly versions: ModelVersionStore
  private optimizationPreview: { modelId: ModelId; baselineRevision: number; imported: ImportedModel; lease: ModelRecord['resourceLease']; stage: OptimizationPreview; appearance: PointCloudAppearanceLease } | undefined
  private optimizationView: OptimizationView = 'result'
  private optimizationDisplay: OptimizationDisplay = 'material'
  private requestedTransformEnabled = true
  private readonly pointAppearances = new Map<ModelId, PointCloudAppearanceLease>()
  private viewportMultisampled = false
  private readonly revisionSequences = new Map<ModelId, number>()
  private readonly objects = new Map<ObjectUuid, THREE.Object3D>()
  private readonly objectModels = new Map<ObjectUuid, ModelId>()
  private readonly originalTransforms = new Map<
    ObjectUuid,
    ObjectTransformSnapshot
  >()
  private readonly events: EngineEventDispatcher
  private readonly resources = new ResourceRegistry()
  private readonly objectOwners = new WeakMap<THREE.Object3D, ModelId>()
  private readonly reportDiagnostic: EngineDiagnosticReporter
  private readonly selection: SelectionController
  private readonly transform: TransformController
  private readonly rendererFactory: () => RendererPort
  private readonly controlsFactory: (
    camera: THREE.Camera,
    domElement: HTMLElement,
  ) => ControlsPort
  private readonly devicePixelRatio: () => number
  private readonly scheduleRender: (callback: FrameRequestCallback) => number
  private readonly cancelRender: (id: number) => void
  private renderer: RendererPort | undefined
  private renderPixelRatio: number | undefined
  private renderWidth = 0
  private renderHeight = 0
  private renderDimensionLimit = DEFAULT_MAX_VIEWPORT_DIMENSION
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
    if (this.renderer !== undefined) {
      configureRenderer(this.renderer)
      this.renderDimensionLimit = maxViewportDimension(this.renderer)
      this.renderPixelRatio = undefined
      if (this.container !== undefined) this.resize(this.container.clientWidth, this.container.clientHeight)
      this.refreshViewportAppearance()
    }
    this.events.emit({ type: 'webgl-context-restored' })
    this.requestRender()
  }

  constructor(options: EditorEngineOptions = {}) {
    this.reportDiagnostic = createSafeDiagnosticReporter(
      options.diagnosticReporter,
    )
    this.events = new EngineEventDispatcher(this.reportDiagnostic)
    this.versions = new ModelVersionStore(this.resources, options.optimizationHistoryByteBudget)
    this.history = new EditorHistory(100, entry => {
      if (entry.kind !== 'model-version') return
      this.safeOptimizationCleanup(() => runCleanupActions([
        () => this.versions.release(entry.beforeVersion),
        () => this.versions.release(entry.afterVersion),
      ]))
    })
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
    this.gridHelper.name = EDITOR_GRID_HELPER_NAME
    this.axesHelper.name = EDITOR_AXES_HELPER_NAME
    const gridMaterial = this.gridHelper.material as THREE.LineBasicMaterial
    gridMaterial.transparent = true
    gridMaterial.opacity = 0.46
    gridMaterial.depthWrite = false
    gridMaterial.toneMapped = false
    this.axesHelper.setColors(0xc87969, 0x92b783, 0x7b9eb9)
    const axesMaterial = this.axesHelper.material as THREE.LineBasicMaterial
    axesMaterial.toneMapped = false
    this.helperLayer.add(this.gridHelper, this.axesHelper)
    this.scene.background = new THREE.Color(VIEWPORT_BACKGROUND)

    const hemisphereLight = new THREE.HemisphereLight(
      HEMISPHERE_SKY_COLOR,
      HEMISPHERE_GROUND_COLOR,
      HEMISPHERE_INTENSITY,
    )
    hemisphereLight.name = 'editor-hemisphere-light'

    const keyLight = new THREE.DirectionalLight(
      KEY_LIGHT_COLOR,
      KEY_LIGHT_INTENSITY,
    )
    keyLight.name = 'editor-key-light'
    keyLight.position.set(4, 7, 6)

    this.scene.add(
      this.modelLayer,
      this.helperLayer,
      hemisphereLight,
      keyLight,
    )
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

    this.transform = new TransformController({
      helperLayer: this.helperLayer,
      resolveObject: (uuid) => this.objects.get(uuid),
      isTransformable: (uuid, object) =>
        this.isTransformableObject(uuid, object),
      getOriginalTransform: (uuid) =>
        this.originalTransforms.get(uuid),
      onTransformCommitted: (uuid, before, after) => {
        this.commitObjectTransform(uuid, before, after)
      },
      onInteractionChanged: (dragging) => {
        this.events.emit({ type: 'transform-interaction-changed', dragging })
      },
      requestRender: () => this.requestRender(),
      controlsFactory:
        options.transformControlsFactory
        ?? createDefaultTransformControls,
    })
  }

  mount(container: HTMLElement): void {
    this.assertActive()

    if (this.container === container && this.renderer !== undefined) {
      return
    }

    if (this.renderer === undefined) {
      this.renderer = this.rendererFactory()
      configureRenderer(this.renderer)
      this.renderDimensionLimit = maxViewportDimension(this.renderer)
      this.resizeDrawingBuffer(Math.max(container.clientWidth, 1), Math.max(container.clientHeight, 1))
      this.renderer.domElement.addEventListener(
        'webglcontextlost',
        this.handleContextLost,
      )
      this.renderer.domElement.addEventListener(
        'webglcontextrestored',
        this.handleContextRestored,
      )
      this.refreshViewportAppearance()
    }

    if (this.controls === undefined) {
      this.controls = this.controlsFactory(
        this.camera,
        this.renderer.domElement,
      )
      this.controls.addEventListener('change', this.handleControlsChange)
    }

    this.transform.mount(
      this.camera,
      this.renderer.domElement,
      this.controls,
    )

    this.container = container
    container.append(this.renderer.domElement)
    this.resize(container.clientWidth, container.clientHeight)
    this.requestRender()
  }

  configureKtx2Loader(loader: KTX2Loader): void {
    if (!(this.renderer instanceof THREE.WebGLRenderer) || this.disposed) {
      throw new Error('KTX2 textures require an active WebGL viewport.')
    }
    loader.detectSupport(this.renderer)
  }

  resize(width: number, height: number): void {
    if (this.disposed || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return
    }

    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    this.resizeDrawingBuffer(width, height)
    this.requestRender()
  }

  private resizeDrawingBuffer(width: number, height: number): void {
    if (this.renderer === undefined) return
    const ratio = viewportPixelRatio(width, height, this.devicePixelRatio(), this.renderDimensionLimit)
    if (this.renderer.setDrawingBufferSize !== undefined) {
      // Change scale and size together: setPixelRatio would first allocate a
      // buffer using the old (potentially much larger) CSS dimensions.
      if (ratio !== this.renderPixelRatio || width !== this.renderWidth || height !== this.renderHeight) {
        this.renderer.setDrawingBufferSize(width, height, ratio)
      }
    } else {
      if (ratio !== this.renderPixelRatio) this.renderer.setPixelRatio(ratio)
      this.renderer.setSize(width, height)
    }
    this.renderPixelRatio = ratio
    this.renderWidth = width
    this.renderHeight = height
  }

  private refreshViewportAppearance(): void {
    if (this.renderer instanceof THREE.WebGLRenderer) {
      const gl = this.renderer.getContext()
      this.viewportMultisampled = (gl.getParameter(gl.SAMPLES) as number) > 1
    } else {
      this.viewportMultisampled = false
    }
    for (const [modelId, record] of this.models) this.installModelAppearance(modelId, record.root)
  }

  private installModelAppearance(modelId: ModelId, root: THREE.Object3D): void {
    const previous = this.pointAppearances.get(modelId)
    this.pointAppearances.delete(modelId)
    try {
      previous?.dispose()
      this.pointAppearances.set(modelId, installPointCloudAppearance(root, { multisampled: this.viewportMultisampled }))
    } catch (error: unknown) {
      // A presentation enhancement must not invalidate a successful import.
      this.reportDiagnostic(error)
    }
  }

  registerModel(model: ImportedModel): ModelId {
    this.assertActive()

    const instanceOrdinal = this.nextInstanceOrdinal
    const modelId = modelIdForOrdinal(instanceOrdinal)
    const root = model.root
    const resources = model.resources
    const source = copyModelSource(model.source)
    const statistics = copyModelStatistics(model.statistics)
    const animations = [...model.animations]
    const preparedIndexes = this.prepareModelObjectIndexes(
      root,
      modelId,
    )
    const warnings = [
      ...model.warnings.map(copyWarning),
      ...preparedIndexes.warnings.map(copyWarning),
    ]
    const recordSnapshot = {
      modelId,
      instanceOrdinal,
      source,
      root,
      animations,
      statistics,
      warnings,
      contentRevision: 0,
      exportedRevision: 0,
    } satisfies Omit<ModelRecord, 'resourceLease'>
    const appliedUuids: PreparedObjectIndex[] = []
    let resourceLease: ModelRecord['resourceLease']

    try {
      for (const entry of preparedIndexes.entries) {
        if (entry.previousUuid === entry.uuid) {
          continue
        }
        entry.object.uuid = entry.uuid
        appliedUuids.push(entry)
      }

      this.modelLayer.add(root)
      for (const entry of preparedIndexes.entries) {
        this.objects.set(entry.uuid, entry.object)
        this.objectModels.set(entry.uuid, modelId)
        this.objectOwners.set(entry.object, modelId)
        this.originalTransforms.set(
          entry.uuid,
          captureObjectTransform(entry.object),
        )
      }

      resourceLease = this.resources.acquire(resources)
    } catch (error: unknown) {
      try {
        runCleanupActions([
          () => this.rollbackObjectIndexes(preparedIndexes.entries, modelId),
          () => {
            if (root.parent === this.modelLayer) {
              this.modelLayer.remove(root)
            }
          },
          () => {
            for (const entry of [...appliedUuids].reverse()) {
              entry.object.uuid = entry.previousUuid
            }
          },
        ])
      } catch {
        // Rollback is best effort; the transaction's original failure wins.
      }
      throw error
    }

    this.models.set(modelId, {
      ...recordSnapshot,
      resourceLease,
    })
    this.installModelAppearance(modelId, root)
    this.nextInstanceOrdinal += 1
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
    const clearSelection =
      selectedUuid !== null &&
      this.objectModels.get(selectedUuid) === modelId

    runCleanupActions([
      () => { if (this.optimizationPreview?.modelId === modelId) this.clearOptimizationPreview() },
      () => {
        if (clearSelection) {
          this.selection.setSelection(null)
        }
      },
      () => {
        if (clearSelection) {
          this.transform.setSelection(null)
        }
      },
      () => record.root.removeFromParent(),
      () => this.removeModelObjectIndexes(modelId),
      () => {
        this.models.delete(modelId)
        this.revisionSequences.delete(modelId)
        this.history.removeModel(modelId)
      },
      () => {
        const appearance = this.pointAppearances.get(modelId)
        this.pointAppearances.delete(modelId)
        appearance?.dispose()
      },
      () => record.resourceLease.release(),
      () => this.events.emit({ type: 'model-removed', modelId }),
      () => this.requestRender(),
    ])
  }

  clearModels(): void {
    runCleanupActions(
      [() => this.history.clear(), ...[...this.models.keys()].map(
        (modelId) => () => this.removeModel(modelId),
      )],
    )
  }

  getObject(uuid: ObjectUuid): THREE.Object3D | undefined {
    return this.objects.get(uuid)
  }

  getModel(modelId: ModelId): ModelView | undefined {
    const record = this.models.get(modelId)
    return record === undefined ? undefined : toModelView(record)
  }

  getOwningModelId(uuid: ObjectUuid): ModelId | undefined {
    return this.objectModels.get(uuid)
  }

  listModelIds(): readonly ModelId[] {
    return [...this.models.keys()]
  }

  listModels(): readonly ModelView[] {
    return [...this.models.values()].map(toModelView)
  }

  updateUserData(
    uuid: ObjectUuid,
    value: JsonObject,
  ): UserDataUpdateResult {
    const update = this.stageUserDataUpdate(uuid, value)
    update.commit()
    return {
      changed: update.changed,
      modelId: update.modelId,
      contentRevision: update.contentRevision,
    }
  }

  /** Finalize only after the inspector Store commit succeeds. */
  stageUserDataUpdate(
    uuid: ObjectUuid,
    value: JsonObject,
  ): UserDataUpdateResult & { commit(): void; rollback(): void } {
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
    const beforeRevision = record.contentRevision
    let previousValue: THREE.Object3D['userData'] = {}
    let canRestore = false
    let before: JsonObject | undefined
    let unchanged: boolean
    try {
      previousValue = object.userData
      canRestore = true
      before = userDataCodec.normalize(previousValue)
      unchanged = userDataCodec.equals(
        before,
        normalized,
      )
    } catch {
      unchanged = false
    }

    if (!unchanged) {
      object.userData = normalized
      record.contentRevision = this.nextContentRevision(modelId)
      this.requestRender()
    }

    const afterRevision = record.contentRevision
    let settled = false
    return {
      changed: !unchanged,
      modelId,
      contentRevision: record.contentRevision,
      commit: () => {
        if (settled || unchanged || this.disposed || this.models.get(modelId) !== record) return
        settled = true
        if (before !== undefined) {
          this.history.push({ kind: 'user-data', modelId, uuid,
            before, after: userDataCodec.clone(normalized), beforeRevision, afterRevision })
        } else {
          // Unsupported external metadata can be repaired, but must never be
          // retained (it may contain cycles or GPU resources) or replayed.
          this.history.removeModel(modelId)
          this.history.discardRedo()
        }
        this.events.emit({ type: 'history-changed' })
      },
      rollback: () => {
        if (settled || unchanged || this.disposed || this.models.get(modelId) !== record) return
        try {
          if (!canRestore) throw new Error('Previous userData could not be read for rollback.')
          object.userData = previousValue
        } catch (error: unknown) {
          // A failed compensating write leaves new, unrecorded content. Do
          // not replay snapshots across that missing transition.
          this.history.removeModel(modelId)
          this.history.discardRedo()
          this.events.emit({ type: 'history-changed' })
          throw error
        }
        record.contentRevision = beforeRevision
        settled = true
        this.requestRender()
      },
    }
  }

  getHistoryState(): HistoryState {
    return this.history.getState()
  }

  isTransformDragging(): boolean {
    return this.transform.isDragging()
  }

  undo(): HistoryChange | null {
    return this.replayHistory('undo')
  }

  redo(): HistoryChange | null {
    return this.replayHistory('redo')
  }

  private replayHistory(direction: HistoryDirection): HistoryChange | null {
    if (this.disposed || this.transform.isDragging()) return null
    const entry = this.history.peek(direction)
    if (entry === undefined) return null
    if (entry.kind === 'model-version') {
      const record = this.models.get(entry.modelId)
      if (!record) return null
      const version = this.versions.get(direction === 'undo' ? entry.beforeVersion : entry.afterVersion)
      const revision = direction === 'undo' ? entry.beforeRevision : entry.afterRevision
      const uuid = this.replaceModelVersion(entry.modelId, version, revision)
      this.clearOptimizationPreview()
      this.history.complete(direction)
      this.events.emit({ type: 'model-replaced', modelId: entry.modelId, contentRevision: revision })
      this.events.emit({ type: 'history-changed' })
      this.requestRender()
      return { kind: entry.kind, modelId: entry.modelId, uuid }
    }
    const object = this.objects.get(entry.uuid)
    const record = this.models.get(entry.modelId)
    if (object === undefined || record === undefined) return null
    if (entry.kind === 'user-data') {
      object.userData = userDataCodec.clone(direction === 'undo' ? entry.before : entry.after)
    } else {
      applyObjectTransform(object, direction === 'undo' ? entry.before : entry.after)
    }
    record.contentRevision = direction === 'undo' ? entry.beforeRevision : entry.afterRevision
    this.history.complete(direction)
    this.events.emit({ type: 'history-changed' })
    this.requestRender()
    return { kind: entry.kind, modelId: entry.modelId, uuid: entry.uuid }
  }

  private nextContentRevision(modelId: ModelId): number {
    const revision = (this.revisionSequences.get(modelId) ?? 0) + 1
    this.revisionSequences.set(modelId, revision)
    return revision
  }

  /** Transfers ownership of the parsed result into an isolated render-only stage. */
  setOptimizationPreview(modelId: ModelId, imported: ImportedModel): void {
    this.assertActive()
    const record = this.models.get(modelId)
    // Even a rejected result is consumed; the caller must not dispose it again.
    const lease = this.resources.acquire(imported.resources)
    let stage: OptimizationPreview | undefined
    let appearance: PointCloudAppearanceLease | undefined
    try {
      if (!record) throw new Error('The optimization source model no longer exists.')
      if (imported.root === record.root || imported.root.parent !== null) throw new Error('Optimization preview must have independent object ownership.')
      stage = new OptimizationPreview(record.root, imported.root)
      appearance = installPointCloudAppearance(imported.root, { multisampled: this.viewportMultisampled })
      stage.setView(this.optimizationView, this.optimizationDisplay)
      this.clearOptimizationPreview()
      this.scene.add(stage.layer)
      this.optimizationPreview = { modelId, baselineRevision: record.contentRevision, imported, lease, stage, appearance }
      this.transform.setEnabled(false)
      this.requestRender()
    } catch (error) {
      this.safeOptimizationCleanup(() => runCleanupActions([() => stage?.dispose(), () => appearance?.dispose(), () => lease.release()]))
      throw error
    }
  }

  clearOptimizationPreview(): void {
    const preview = this.optimizationPreview
    this.optimizationPreview = undefined
    if (!preview) return
    this.safeOptimizationCleanup(() => runCleanupActions([() => preview.stage.dispose(), () => preview.appearance.dispose(), () => preview.lease.release()]))
    this.transform.setEnabled(this.requestedTransformEnabled)
    this.requestRender()
  }

  setOptimizationView(view: OptimizationView, display: OptimizationDisplay): void {
    this.optimizationPreview?.stage.setView(view, display)
    this.optimizationView = view
    this.optimizationDisplay = display
    this.requestRender()
  }

  applyOptimizationPreview(modelId: ModelId, expectedRevision: number): boolean {
    const preview = this.optimizationPreview, record = this.models.get(modelId)
    if (this.disposed || this.transform.isDragging() || !preview || preview.modelId !== modelId || !record || record.contentRevision !== expectedRevision || preview.baselineRevision !== expectedRevision) return false
    this.validateVersionIdentities(modelId, preview.imported.root)
    const before = this.captureModelVersion(record)
    const after: ModelVersion = { model: preview.imported, originalTransforms: new Map(before.originalTransforms) }
    const beforeVersion = this.versions.retain(before)
    let afterVersion: string
    try { afterVersion = this.versions.retain(after) } catch (error) {
      this.safeOptimizationCleanup(() => this.versions.release(beforeVersion))
      throw error
    }
    const beforeRevision = record.contentRevision
    const afterRevision = this.nextContentRevision(modelId)
    let uuid: ObjectUuid
    try { uuid = this.replaceModelVersion(modelId, after, afterRevision) } catch (error) {
      this.safeOptimizationCleanup(() => runCleanupActions([() => this.versions.release(beforeVersion), () => this.versions.release(afterVersion)]))
      throw error
    }
    // Replacement acquired an active lease; disposing the preview now cannot release live resources.
    this.clearOptimizationPreview()
    this.history.push({ kind: 'model-version', modelId, uuid, beforeVersion, afterVersion, beforeRevision, afterRevision })
    this.events.emit({ type: 'model-replaced', modelId, contentRevision: afterRevision })
    this.events.emit({ type: 'history-changed' })
    this.requestRender()
    return true
  }

  private captureModelVersion(record: ModelRecord): ModelVersion {
    return {
      model: { root: record.root, animations: [...record.animations], source: copyModelSource(record.source), statistics: copyModelStatistics(record.statistics), warnings: record.warnings.map(copyWarning), resources: collectModelResources(record.root) },
      originalTransforms: new Map([...this.originalTransforms].filter(([uuid]) => this.objectModels.get(uuid) === record.modelId)),
    }
  }

  private validateVersionIdentities(modelId: ModelId, root: THREE.Object3D): THREE.Object3D[] {
    const pending = [root], objects: THREE.Object3D[] = [], seen = new Set<THREE.Object3D>(), uuids = new Set<string>()
    while (pending.length) {
      const object = pending.pop()!, uuid = object.uuid as ObjectUuid
      if (seen.has(object) || uuids.has(uuid)) throw new Error('Duplicate model version object identity or UUID.')
      const owner = this.objectModels.get(uuid)
      if (owner !== undefined && owner !== modelId) throw new Error('Model version UUID conflicts with another model.')
      const objectOwner = this.objectOwners.get(object)
      if (objectOwner !== undefined && objectOwner !== modelId) throw new Error('Model version object identity belongs to another model.')
      seen.add(object); uuids.add(uuid); objects.push(object)
      pending.push(...object.children)
    }
    return objects
  }

  private replaceModelVersion(modelId: ModelId, version: ModelVersion, revision: number): ObjectUuid {
    const record = this.models.get(modelId)
    if (!record) throw new Error('The model to replace no longer exists.')
    const entries = this.validateVersionIdentities(modelId, version.model.root)
    const previous = this.captureModelVersion(record), oldRoot = record.root, oldLease = record.resourceLease, oldRevision = record.contentRevision
    const selected = this.selection.getSelection()
    const wasSelected = selected !== null && this.objectModels.get(selected) === modelId
    const selectedAfter = wasSelected && entries.some(object => object.uuid === selected) ? selected : version.model.root.uuid as ObjectUuid
    const lease = this.resources.acquire(version.model.resources)
    const previousParent = version.model.root.parent
    const install = (snapshot: ModelVersion): void => {
      this.removeModelObjectIndexes(modelId)
      const pending = [snapshot.model.root]
      while (pending.length) {
        const object = pending.pop()!, uuid = object.uuid as ObjectUuid
        this.objects.set(uuid, object); this.objectModels.set(uuid, modelId); this.objectOwners.set(object, modelId)
        this.originalTransforms.set(uuid, snapshot.originalTransforms.get(uuid) ?? captureObjectTransform(object))
        pending.push(...object.children)
      }
    }
    try {
      this.modelLayer.add(version.model.root)
      install(version)
      oldRoot.removeFromParent()
      // Source and its original unit/provenance stay attached to the same model ID.
      Object.assign(record, { root: version.model.root, animations: [...version.model.animations], statistics: copyModelStatistics(version.model.statistics), warnings: version.model.warnings.map(copyWarning), resourceLease: lease, contentRevision: revision })
    } catch (error) {
      this.safeOptimizationCleanup(() => runCleanupActions([
        () => version.model.root.removeFromParent(),
        () => previousParent?.add(version.model.root),
        () => this.modelLayer.add(oldRoot),
        () => install(previous),
        () => { Object.assign(record, { root: oldRoot, animations: [...previous.model.animations], statistics: copyModelStatistics(previous.model.statistics), warnings: previous.model.warnings.map(copyWarning), resourceLease: oldLease, contentRevision: oldRevision }) },
        () => lease.release(),
      ]))
      throw error
    }
    this.installModelAppearance(modelId, record.root)
    if (wasSelected) this.safeOptimizationCleanup(() => { this.setSelection(null); this.setSelection(selectedAfter) })
    this.safeOptimizationCleanup(() => oldLease.release())
    return selectedAfter
  }

  private safeOptimizationCleanup(action: () => void): void {
    try { action() } catch (error) { this.reportDiagnostic(error) }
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
    if (this.optimizationPreview) return this.selection.getSelection()
    if (this.transform.consumeSelectionSuppression()) {
      return this.selection.getSelection()
    }
    return this.selection.pick(clientX, clientY)
  }

  setSelection(uuid: ObjectUuid | null): void {
    this.selection.setSelection(uuid)
    this.transform.setSelection(uuid)
  }

  setTransformMode(mode: TransformMode): void {
    this.transform.setMode(mode)
  }

  getTransformMode(): TransformMode {
    return this.transform.getMode()
  }

  getTransformSelectionState(): TransformSelectionState {
    return this.transform.getSelectionState()
  }

  setTransformInteractionEnabled(enabled: boolean): void {
    this.requestedTransformEnabled = enabled
    this.transform.setEnabled(enabled && this.optimizationPreview === undefined)
  }

  resetSelectedTransform(): boolean {
    if (this.optimizationPreview) return false
    return this.transform.resetSelection()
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
    try {
      const requestId = this.scheduleRender(() => {
        this.frameRequestId = undefined
        this.renderQueued = false
        if (this.disposed || this.renderer === undefined) {
          return
        }

        this.selection.update()
        this.scene.updateMatrixWorld(true)
        if (this.optimizationPreview) this.optimizationPreview.stage.render(this.renderer, this.scene, this.camera, this.renderWidth, this.renderHeight, this.helperLayer)
        else this.renderer.render(this.scene, this.camera)
      })
      if (this.renderQueued) {
        this.frameRequestId = requestId
      }
    } catch (error: unknown) {
      this.frameRequestId = undefined
      this.renderQueued = false
      this.reportDiagnostic(error)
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

    const frameRequestId = this.frameRequestId
    this.frameRequestId = undefined
    this.renderQueued = false
    const controls = this.controls
    this.controls = undefined
    const renderer = this.renderer
    this.renderer = undefined
    this.container = undefined

    runCleanupActions([
      () => {
        if (frameRequestId !== undefined) {
          this.cancelRender(frameRequestId)
        }
      },
      () => this.transform.dispose(),
      () => this.selection.dispose(),
      () => this.clearOptimizationPreview(),
      () => this.clearModels(),
      () => this.history.clear(),
      () => this.resources.dispose(),
      () => {
        controls?.removeEventListener(
          'change',
          this.handleControlsChange,
        )
      },
      () => controls?.dispose(),
      () => {
        renderer?.domElement.removeEventListener(
          'webglcontextlost',
          this.handleContextLost,
        )
      },
      () => {
        renderer?.domElement.removeEventListener(
          'webglcontextrestored',
          this.handleContextRestored,
        )
      },
      () => renderer?.domElement.remove(),
      () => renderer?.dispose(),
      () => disposeLineHelper(this.gridHelper),
      () => disposeLineHelper(this.axesHelper),
      () => this.modelLayer.removeFromParent(),
      () => this.helperLayer.removeFromParent(),
      () => this.events.clear(),
    ])
  }

  private assertActive(): void {
    if (this.disposed) {
      throw new Error('EditorEngine has been disposed.')
    }
  }

  private prepareModelObjectIndexes(
    root: THREE.Object3D,
    modelId: ModelId,
  ): PreparedModelIndexes {
    const reservedUuids = new Set<string>(this.objects.keys())
    const entries: PreparedObjectIndex[] = []
    const warnings: EditorWarning[] = []
    const visited = new Set<THREE.Object3D>()
    const pending: Array<{
      object: THREE.Object3D
      regenerateWithAncestor: boolean
    }> = [{ object: root, regenerateWithAncestor: false }]

    while (pending.length > 0) {
      const current = pending.pop()
      if (current === undefined) {
        break
      }
      const { object, regenerateWithAncestor } = current
      if (visited.has(object)) {
        throw new Error(
          'Model graph contains a duplicate, cycle, or repeated object identity.',
        )
      }
      const ownerModelId = this.objectOwners.get(object)
      if (ownerModelId !== undefined) {
        throw new Error(
          `Object identity is already owned by model ${ownerModelId}.`,
        )
      }
      visited.add(object)

      const previousUuid = object.uuid
      const hasConflict =
        !regenerateWithAncestor && reservedUuids.has(previousUuid)
      const regenerate = regenerateWithAncestor || hasConflict

      let uuid = previousUuid
      if (regenerate) {
        do {
          uuid = THREE.MathUtils.generateUUID()
        } while (reservedUuids.has(uuid))
      }

      if (hasConflict) {
        warnings.push({
          code: 'OBJECT_UUID_CONFLICT',
          message:
            `Runtime UUID conflict for ${previousUuid}; reassigned the ` +
            'conflicting object and its descendants.',
          modelId,
          objectUuid: uuid as ObjectUuid,
        })
      }

      const brandedUuid = uuid as ObjectUuid
      reservedUuids.add(uuid)
      entries.push({
        object,
        previousUuid,
        uuid: brandedUuid,
      })

      const children = [...object.children]
      for (let index = children.length - 1; index >= 0; index -= 1) {
        const child = children[index]
        if (child !== undefined) {
          pending.push({
            object: child,
            regenerateWithAncestor: regenerate,
          })
        }
      }
    }

    return { entries, warnings }
  }

  private rollbackObjectIndexes(
    entries: readonly PreparedObjectIndex[],
    modelId: ModelId,
  ): void {
    for (const entry of entries) {
      if (
        this.objects.get(entry.uuid) === entry.object &&
        this.objectModels.get(entry.uuid) === modelId
      ) {
        this.objects.delete(entry.uuid)
        this.objectModels.delete(entry.uuid)
        this.originalTransforms.delete(entry.uuid)
      }
      if (this.objectOwners.get(entry.object) === modelId) {
        this.objectOwners.delete(entry.object)
      }
    }
  }

  private removeModelObjectIndexes(modelId: ModelId): void {
    for (const [uuid, ownerModelId] of this.objectModels) {
      if (ownerModelId === modelId) {
        this.objectModels.delete(uuid)
        this.originalTransforms.delete(uuid)
        const object = this.objects.get(uuid)
        this.objects.delete(uuid)
        if (
          object !== undefined &&
          this.objectOwners.get(object) === modelId
        ) {
          this.objectOwners.delete(object)
        }
      }
    }
  }

  private isTransformableObject(
    uuid: ObjectUuid,
    object: THREE.Object3D,
  ): boolean {
    const modelId = this.objectModels.get(uuid)
    const record =
      modelId === undefined ? undefined : this.models.get(modelId)
    if (
      record === undefined
      || (object === record.root && !(object instanceof THREE.Points))
      || object instanceof THREE.Bone
      || object instanceof THREE.Camera
      || object instanceof THREE.Light
    ) {
      return false
    }
    return (
      object instanceof THREE.Group
      || object instanceof THREE.Mesh
      || object instanceof THREE.SkinnedMesh
      || object instanceof THREE.Points
    )
  }

  private commitObjectTransform(
    uuid: ObjectUuid,
    before: ObjectTransformSnapshot,
    after: ObjectTransformSnapshot,
  ): void {
    const modelId = this.objectModels.get(uuid)
    const record =
      modelId === undefined ? undefined : this.models.get(modelId)
    if (modelId === undefined || record === undefined) {
      return
    }
    const beforeRevision = record.contentRevision
    record.contentRevision = this.nextContentRevision(modelId)
    this.history.push({ kind: 'transform', uuid, modelId, before, after,
      beforeRevision, afterRevision: record.contentRevision })
    this.events.emit({
      type: 'object-transformed',
      uuid,
      modelId,
      contentRevision: record.contentRevision,
    })
    this.requestRender()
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
