import { createPinia, type Pinia } from 'pinia'
import { watch } from 'vue'
import { OptimizationController } from '@/editor/OptimizationController'
import { loadOptimizationResult } from '@/services/optimization/loadOptimizationResult'

import {
  runCleanupActions,
  type CleanupAction,
} from '@/editor/cleanup'
import {
  EditorEngine,
  type EditorEngineOptions,
} from '@/editor/EditorEngine'
import { createSafeDiagnosticReporter } from '@/editor/events'
import { disposeCollectedModelResources } from '@/editor/ResourceRegistry'
import { yieldForPaint } from '@/editor/yieldForPaint'
import { BrowserDownloadPort } from '@/services/export/downloadArtifact'
import {
  GlbExportService,
  type GlbExportServiceOptions,
} from '@/services/export/GlbExportService'
import {
  ModelImportService,
  type ModelImportServiceOptions,
} from '@/services/import/ModelImportService'
import {
  ModelLoadQueue,
  OperationCancelled,
  type ImportContext,
} from '@/services/import/ModelLoadQueue'
import {
  DependencySupplementError,
  type ResourceAttempt,
} from '@/services/import/ResourceBundle'
import {
  ResourceBundleRegistry,
  type ResourceBundleRegistryOptions,
} from '@/services/import/ResourceBundleRegistry'
import {
  useEditorStore,
  type UserDataDraftState,
} from '@/stores/editorStore'
import type {
  ExportScope,
  FeedbackMessage,
  CollectedModelResources,
  LoadQueueItem,
  LoadQueueItemDto,
  ModelId,
  ModelSummaryDto,
  ModelView,
  ObjectUuid,
  OperationToken,
  QueueItemId,
  SelectedObjectDto,
  TransformMode,
  UserDataDraftWriteStamp,
} from '@/types/editor'
import type { UserDataValidationIssue } from '@/types/errors'
import type { JsonObject } from '@/types/json'
import type {
  ConfirmationGateway,
  DownloadPort,
} from '@/types/ports'
import { projectSceneTree } from '@/utils/sceneTree'
import {
  collectModelResources,
  createCollectedModelResources,
} from '@/utils/modelStatistics'
import { userDataCodec } from '@/utils/userDataCodec'
import { getModelDimensions } from '@/services/import/modelUnits'

type EditorStore = ReturnType<typeof useEditorStore>
type DiagnosticReporter = (error: unknown) => void

interface SelectionTransactionSnapshot {
  readonly uuid: ObjectUuid | null
  readonly modelId: ModelId | null
  readonly summary: SelectedObjectDto | null
  readonly draft: UserDataDraftState
  readonly selectedTransformable: boolean
  readonly selectedTransformResettable: boolean
}

type DraftGuardReason =
  | { kind: 'history'; direction: 'undo' | 'redo' }
  | { kind: 'selection'; targetUuid: ObjectUuid | null }
  | { kind: 'export'; scope: ExportScope }
  | { kind: 'remove-model'; modelId: ModelId }
  | { kind: 'clear-workspace' }
  | {
      kind: 'switch-editor-mode'
      targetMode: 'form' | 'json'
    }

export interface BeforeUnloadPort {
  addEventListener(
    type: 'beforeunload',
    listener: (event: BeforeUnloadEvent) => void,
  ): void
  removeEventListener(
    type: 'beforeunload',
    listener: (event: BeforeUnloadEvent) => void,
  ): void
}

export interface CreateEditorSessionOptions {
  readonly pinia?: Pinia
  readonly confirmation?: ConfirmationGateway
  readonly download?: DownloadPort
  readonly beforeUnload?: BeforeUnloadPort
  readonly diagnosticReporter?: DiagnosticReporter
  readonly engineOptions?: EditorEngineOptions
  readonly registryOptions?: ResourceBundleRegistryOptions
  readonly importOptions?: ModelImportServiceOptions
  readonly exportOptions?: GlbExportServiceOptions
  readonly operationIdFactory?: () => string
  readonly beforeImportPaint?: (signal?: AbortSignal) => Promise<void>
}

export interface EditorSession {
  readonly store: EditorStore
  readonly optimization: OptimizationController
  mountViewport(element: HTMLElement): void
  unmountViewport(): void
  resizeViewport(width: number, height: number): void
  requestViewportSelection(
    clientX: number,
    clientY: number,
  ): Promise<boolean>
  appendFiles(files: readonly File[]): void
  requestSelection(uuid: ObjectUuid | null): Promise<boolean>
  updateStructuredUserDataDraft(
    value: JsonObject,
    stamp: UserDataDraftWriteStamp,
  ): boolean
  updateJsonUserDataDraft(
    value: string,
    stamp: UserDataDraftWriteStamp,
  ): boolean
  updateInvalidUserDataDraft(
    issues: readonly UserDataValidationIssue[],
    stamp: UserDataDraftWriteStamp,
  ): boolean
  requestEditorMode(mode: 'form' | 'json'): Promise<boolean>
  applyUserDataDraft(): Promise<boolean>
  discardUserDataDraft(): void
  undo(): Promise<boolean>
  redo(): Promise<boolean>
  exportAll(): Promise<void>
  exportSelectedModel(): Promise<void>
  exportModel(modelId: ModelId): Promise<void>
  removeSelectedModel(): Promise<void>
  clearWorkspace(): Promise<void>
  retryQueueItem(id: QueueItemId, dependencies?: readonly File[]): void
  removeQueueItem(id: QueueItemId): void
  frameAll(): void
  frameSelectedModel(): void
  setTransformMode(mode: TransformMode): void
  resetSelectedTransform(): boolean
  setTransformInteractionEnabled(enabled: boolean): void
  dispose(): void
}

const defaultConfirmation: ConfirmationGateway = {
  resolveDraft: async () => 'cancel',
  confirmDiscardDirtyModels: async () => false,
  confirmExportWarnings: async () => false,
}

function defaultBeforeUnloadPort(): BeforeUnloadPort | undefined {
  if (typeof window === 'undefined') {
    return undefined
  }
  return {
    addEventListener: (type, listener) => {
      window.addEventListener(type, listener)
    },
    removeEventListener: (type, listener) => {
      window.removeEventListener(type, listener)
    },
  }
}

function copyStatistics(model: ModelView): ModelSummaryDto['statistics'] {
  return {
    nodeCount: model.statistics.nodeCount,
    meshCount: model.statistics.meshCount,
    triangleCount: model.statistics.triangleCount,
    pointCount: model.statistics.pointCount,
    materialCount: model.statistics.materialCount,
    textureCount: model.statistics.textureCount,
    animationCount: model.statistics.animationCount,
  }
}

function toModelSummary(
  model: ModelView,
  dimensions: readonly [number, number, number] | null,
): ModelSummaryDto {
  const rootName = model.root.name.trim()
  return {
    modelId: model.modelId,
    sourceName: model.source.fileName,
    byteLength: model.source.byteLength,
    format: model.source.format,
    displayName:
      rootName.length > 0 ? rootName : model.source.fileName,
    rootUuid: model.root.uuid as ObjectUuid,
    statistics: copyStatistics(model),
    warningCount: model.warnings.length,
    contentRevision: model.contentRevision,
    exportedRevision: model.exportedRevision,
    isDirty: model.contentRevision !== model.exportedRevision,
    ...(model.source.units === undefined ? {} : { units: { ...model.source.units } }),
    dimensions,
  }
}

function toQueueItemDto(item: Readonly<LoadQueueItem>): LoadQueueItemDto {
  return {
    queueItemId: item.queueItemId,
    batchId: item.batchId,
    bundleId: item.bundleId,
    mainFileName: item.mainFile.displayName,
    mainFileSize: item.mainFile.byteLength,
    format: item.format,
    stableOrder: item.stableOrder,
    attempt: item.attempt,
    status: item.status,
    phase: item.phase,
    progress: item.progress,
    warnings: item.warnings.map((warning) => ({ ...warning })),
    error:
      item.error === null
        ? null
        : {
            ...item.error,
            scope: { ...item.error.scope },
          },
  }
}

function objectLabel(object: ModelView['root']): string {
  const name = object.name.trim()
  return name.length > 0 ? name : object.type
}

function toSelectedObject(
  modelId: ModelId,
  object: ModelView['root'],
): SelectedObjectDto {
  const hierarchy: string[] = []
  let current: ModelView['root'] | null = object
  while (current !== null) {
    hierarchy.unshift(objectLabel(current))
    current = current.parent
  }
  return {
    uuid: object.uuid as ObjectUuid,
    modelId,
    name: object.name,
    objectType: object.type,
    hierarchyPath: hierarchy.join(' / '),
  }
}

function blockingIssue(
  issues: readonly UserDataValidationIssue[],
): boolean {
  return issues.some((issue) => issue.severity === 'error')
}

function jsonParseIssue(error: unknown): UserDataValidationIssue {
  return {
    path: '$',
    code: 'ROOT_NOT_OBJECT',
    severity: 'error',
    message:
      error instanceof Error ? error.message : 'Invalid JSON text.',
  }
}

const cleanedUncommittedResourceSets =
  new WeakSet<CollectedModelResources>()

function addResourceDifference<T>(
  source: ReadonlySet<T>,
  excluded: ReadonlySet<T>,
  target: Set<T>,
): void {
  for (const resource of source) {
    if (!excluded.has(resource)) {
      target.add(resource)
    }
  }
}

function disposeUncommittedImportResources(
  resources: CollectedModelResources,
  committedModels: readonly ModelView[],
): void {
  if (cleanedUncommittedResourceSets.has(resources)) {
    return
  }
  cleanedUncommittedResourceSets.add(resources)

  const committed = createCollectedModelResources()
  for (const model of committedModels) {
    collectModelResources(model.root, committed)
  }

  const disposable = createCollectedModelResources()
  addResourceDifference(
    resources.geometries,
    committed.geometries,
    disposable.geometries,
  )
  addResourceDifference(
    resources.materials,
    committed.materials,
    disposable.materials,
  )
  addResourceDifference(
    resources.textures,
    committed.textures,
    disposable.textures,
  )
  addResourceDifference(
    resources.skeletons,
    committed.skeletons,
    disposable.skeletons,
  )
  disposeCollectedModelResources(disposable)
}

function safeProperty(
  value: object,
  property: PropertyKey,
): unknown {
  try {
    return Reflect.get(value, property)
  } catch {
    return undefined
  }
}

function safeFailureSummary(
  value: unknown,
  fallback: string,
): string {
  if (typeof value === 'string') {
    return value.length > 0 ? value : fallback
  }
  if (
    value === null
    || (typeof value !== 'object' && typeof value !== 'function')
  ) {
    try {
      return value === undefined
        ? fallback
        : `${typeof value}: ${String(value)}`
    } catch {
      return fallback
    }
  }

  const name = safeProperty(value, 'name')
  const message = safeProperty(value, 'message')
  const safeName =
    typeof name === 'string' && name.length > 0 ? name : undefined
  const safeMessage =
    typeof message === 'string' && message.length > 0
      ? message
      : undefined
  if (safeName !== undefined && safeMessage !== undefined) {
    return `${safeName}: ${safeMessage}`
  }
  return safeMessage ?? safeName ?? fallback
}

function safeIterableValues(
  value: unknown,
  limit: number,
): unknown[] {
  if (
    value === null
    || (typeof value !== 'object' && typeof value !== 'function')
  ) {
    return []
  }

  const iteratorFactory = safeProperty(value, Symbol.iterator)
  if (typeof iteratorFactory !== 'function') {
    return []
  }

  let iterator: unknown
  try {
    iterator = Reflect.apply(iteratorFactory, value, [])
  } catch {
    return []
  }
  if (
    iterator === null
    || (typeof iterator !== 'object' && typeof iterator !== 'function')
  ) {
    return []
  }

  const next = safeProperty(iterator, 'next')
  if (typeof next !== 'function') {
    return []
  }

  const values: unknown[] = []
  for (let index = 0; index < limit; index += 1) {
    let step: unknown
    try {
      step = Reflect.apply(next, iterator, [])
    } catch {
      break
    }
    if (
      step === null
      || (typeof step !== 'object' && typeof step !== 'function')
    ) {
      break
    }
    if (safeProperty(step, 'done') === true) {
      break
    }
    values.push(safeProperty(step, 'value'))
  }
  return values
}

function safeTechnicalMessage(error: unknown): string {
  const fallback = 'Unknown operation failure.'
  try {
    let message = safeFailureSummary(error, fallback)
    if (
      error !== null
      && (typeof error === 'object' || typeof error === 'function')
    ) {
      const causes = safeIterableValues(
        safeProperty(error, 'errors'),
        32,
      ).map((cause) =>
        safeFailureSummary(cause, 'Unknown nested failure.'),
      )
      if (causes.length > 0) {
        message += ` Causes: ${causes.join('; ')}`
      }
    }
    const bounded = message.slice(0, 2_000)
    return bounded.length > 0 ? bounded : fallback
  } catch {
    return fallback
  }
}

function isOperationCancelled(error: unknown): boolean {
  try {
    return error instanceof OperationCancelled
  } catch {
    return false
  }
}

export function createEditorSession(
  options: CreateEditorSessionOptions = {},
): EditorSession {
  const store = useEditorStore(options.pinia ?? createPinia())
  const constructionCleanup: CleanupAction[] = [
    () => store.$dispose(),
  ]

  try {
  const reportDiagnostic = createSafeDiagnosticReporter(
    options.diagnosticReporter,
  )
  const confirmation = options.confirmation ?? defaultConfirmation
  const download = options.download ?? new BrowserDownloadPort()
  constructionCleanup.push(() => download.dispose())
  const beforeUnload =
    options.beforeUnload ?? defaultBeforeUnloadPort()
  const registry = new ResourceBundleRegistry(options.registryOptions)
  constructionCleanup.push(() => registry.dispose())
  const engine = new EditorEngine({
    ...options.engineOptions,
    diagnosticReporter: reportDiagnostic,
  })
  constructionCleanup.push(() => engine.dispose())
  const importService = new ModelImportService({
    configureKtx2Loader: (loader) => engine.configureKtx2Loader(loader),
    ...options.importOptions,
  })
  const operationIdFactory =
    options.operationIdFactory ?? (() => crypto.randomUUID())

  let workspaceGeneration = 0
  let exportSequence = 0
  let activeExportOperationId: string | null = null
  let feedbackSequence = 0
  let disposed = false
  let lifecycleEpoch = 0
  let draftTransactionTail: Promise<void> = Promise.resolve()
  let pendingModelRemoval: Promise<void> | null = null
  let pendingWorkspaceClear: Promise<void> | null = null
  let viewport: HTMLElement | null = null
  const measuredModels = new Map<ModelId, {
    root: ModelView['root']
    revision: number
    dimensions: readonly [number, number, number] | null
  }>()
  const summarizeModel = (model: ModelView): ModelSummaryDto => {
    const cached = measuredModels.get(model.modelId)
    if (cached?.root === model.root && cached.revision === model.contentRevision) {
      return toModelSummary(model, cached.dimensions)
    }
    let dimensions: readonly [number, number, number] | null = null
    try {
      dimensions = getModelDimensions(model.root)
    } catch (error: unknown) {
      // Measurement is presentation data; one bad bound must not hide models.
      reportDiagnostic(error)
    }
    measuredModels.set(model.modelId, { root: model.root, revision: model.contentRevision, dimensions })
    return toModelSummary(model, dimensions)
  }

  const isLifecycleCurrent = (epoch: number): boolean =>
    !disposed && epoch === lifecycleEpoch

  const enqueueDraftTransaction = <T>(
    cancelledValue: T,
    action: (epoch: number) => T | Promise<T>,
  ): Promise<T> => {
    const epoch = lifecycleEpoch
    const result = draftTransactionTail.then(async () => {
      if (!isLifecycleCurrent(epoch)) {
        return cancelledValue
      }
      try {
        const value = await action(epoch)
        return isLifecycleCurrent(epoch) ? value : cancelledValue
      } catch (error: unknown) {
        if (!isLifecycleCurrent(epoch)) {
          return cancelledValue
        }
        throw error
      }
    })
    draftTransactionTail = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  const safeStoreCall = (action: () => void): void => {
    try {
      action()
    } catch (error: unknown) {
      reportDiagnostic(error)
    }
  }

  const commitLocalDraftState = (
    draftState: UserDataDraftState,
    stamp: UserDataDraftWriteStamp,
  ): boolean => {
    try {
      return store.setLocalDraftState(draftState, stamp)
    } catch (error: unknown) {
      reportDiagnostic(error)
      return false
    }
  }

  const draftEditingBlocked = (): boolean =>
    store.workspacePhase === 'exporting'
    || store.operationFlags.isApplyingDraft
    || store.operationFlags.isRemovingModel
    || store.operationFlags.isClearingWorkspace
    || store.operationFlags.isReplayingHistory

  const reportUserFailure = (
    operation: string,
    title: string,
    error: unknown,
  ): void => {
    reportDiagnostic(error)
    if (disposed) {
      return
    }
    const feedback: FeedbackMessage = {
      id: `operation-error:${operation}:${++feedbackSequence}`,
      level: 'error',
      title,
      detail: safeTechnicalMessage(error),
      persistent: true,
    }
    safeStoreCall(() => {
      store.addFeedback(feedback)
    })
  }

  const assignDraftStateDirectly = (
    draftState: UserDataDraftState,
    epoch: number,
  ): void => {
    const baseline =
      draftState.baseline === null
        ? null
        : userDataCodec.clone(draftState.baseline)
    const draft =
      draftState.draft === null
        ? null
        : userDataCodec.clone(draftState.draft)
    const issues = draftState.validationIssues.map(
      (issue) => ({ ...issue }),
    )
    runCleanupActions(
      [
        () => {
          if (isLifecycleCurrent(epoch)) {
            store.userDataBaseline = baseline
          }
        },
        () => {
          if (isLifecycleCurrent(epoch)) {
            store.userDataDraft = draft
          }
        },
        () => {
          if (isLifecycleCurrent(epoch)) {
            store.userDataJsonText = draftState.jsonText
          }
        },
        () => {
          if (isLifecycleCurrent(epoch)) {
            store.userDataEditorMode = draftState.editorMode
          }
        },
        () => {
          if (isLifecycleCurrent(epoch)) {
            store.userDataDraftDirty = draftState.dirty
          }
        },
        () => {
          if (isLifecycleCurrent(epoch)) {
            store.validationIssues = issues
          }
        },
      ],
      'Draft Store recovery was incomplete.',
    )
  }

  const captureSelectionSnapshot =
    (): SelectionTransactionSnapshot => ({
      uuid: store.selectedUuid,
      modelId: store.selectedModelId,
      summary:
        store.selectedObjectSummary === null
          ? null
          : { ...store.selectedObjectSummary },
      draft: {
        baseline:
          store.userDataBaseline === null
            ? null
            : userDataCodec.clone(store.userDataBaseline),
        draft:
          store.userDataDraft === null
            ? null
            : userDataCodec.clone(store.userDataDraft),
        jsonText: store.userDataJsonText,
        editorMode: store.userDataEditorMode,
        dirty: store.userDataDraftDirty,
        validationIssues: store.validationIssues.map(
          (issue) => ({ ...issue }),
        ),
      },
      selectedTransformable: store.selectedTransformable,
      selectedTransformResettable: store.selectedTransformResettable,
    })

  const restoreSelectionSnapshot = (
    snapshot: SelectionTransactionSnapshot,
  ): void => {
    const summary =
      snapshot.summary === null ? null : { ...snapshot.summary }
    const baseline =
      snapshot.draft.baseline === null
        ? null
        : userDataCodec.clone(snapshot.draft.baseline)
    const draft =
      snapshot.draft.draft === null
        ? null
        : userDataCodec.clone(snapshot.draft.draft)
    const issues = snapshot.draft.validationIssues.map(
      (issue) => ({ ...issue }),
    )
    runCleanupActions(
      [
        () => {
          store.selectedUuid = snapshot.uuid
        },
        () => {
          store.selectedModelId = snapshot.modelId
        },
        () => {
          store.selectedObjectSummary = summary
        },
        () => {
          store.userDataBaseline = baseline
        },
        () => {
          store.userDataDraft = draft
        },
        () => {
          store.userDataJsonText = snapshot.draft.jsonText
        },
        () => {
          store.userDataEditorMode = snapshot.draft.editorMode
        },
        () => {
          store.userDataDraftDirty = snapshot.draft.dirty
        },
        () => {
          store.validationIssues = issues
        },
        () => {
          store.selectedTransformable = snapshot.selectedTransformable
        },
        () => {
          store.selectedTransformResettable =
            snapshot.selectedTransformResettable
        },
      ],
      'Selection Store rollback was incomplete.',
    )
  }

  const syncModelsAndTree = (): void => {
    const models = engine.listModels()
    const activeIds = new Set(models.map((model) => model.modelId))
    for (const modelId of measuredModels.keys()) {
      if (!activeIds.has(modelId)) measuredModels.delete(modelId)
    }
    safeStoreCall(() => {
      store.setModels(models.map(summarizeModel))
    })
    safeStoreCall(() => {
      store.setSceneTree(projectSceneTree(models).nodes)
    })
  }

  const syncTransformSelectionState = (): void => {
    safeStoreCall(() => {
      store.setTransformSelectionState(
        engine.getTransformSelectionState(),
      )
    })
    safeStoreCall(() => {
      store.historyState = engine.getHistoryState()
      store.isTransformDragging = engine.isTransformDragging()
    })
  }

  const commitAppliedDraftToStore = (
    draftState: UserDataDraftState,
    epoch: number,
  ): boolean => {
    if (!isLifecycleCurrent(epoch)) {
      return false
    }
    const models = engine.listModels()
    const summaries = models.map(summarizeModel)
    const sceneTree = projectSceneTree(models).nodes
    if (!isLifecycleCurrent(epoch)) {
      return false
    }
    store.setDraftState(draftState)
    if (!isLifecycleCurrent(epoch)) {
      return false
    }
    store.setModels(summaries)
    if (!isLifecycleCurrent(epoch)) {
      return false
    }
    store.setSceneTree(sceneTree)
    return isLifecycleCurrent(epoch)
  }

  const recoverAppliedDraftStore = (
    draftState: UserDataDraftState,
    epoch: number,
  ): boolean => {
    if (!isLifecycleCurrent(epoch)) {
      return false
    }
    const models = engine.listModels()
    const summaries = models.map(summarizeModel)
    const sceneTree = projectSceneTree(models).nodes
    if (!isLifecycleCurrent(epoch)) {
      return false
    }
    runCleanupActions(
      [
        () => assignDraftStateDirectly(draftState, epoch),
        () => {
          if (isLifecycleCurrent(epoch)) {
            store.models = summaries
          }
        },
        () => {
          if (isLifecycleCurrent(epoch)) {
            store.sceneTree = sceneTree
          }
        },
      ],
      'Applied metadata Store recovery was incomplete.',
    )
    return isLifecycleCurrent(epoch)
  }

  const queueDiagnosticsToFeedback = (): void => {
    for (const diagnostic of queue.getDiagnostics()) {
      const feedback: FeedbackMessage = {
        id:
          `queue-cleanup:${diagnostic.queueItemId}:`
          + `${diagnostic.stage}`,
        level: 'warning',
        title: 'Resource cleanup needs attention',
        detail: diagnostic.technicalMessage,
        persistent: true,
      }
      safeStoreCall(() => {
        store.addFeedback(feedback)
      })
    }
  }

  const syncQueue = (): void => {
    const snapshot = queue.getSnapshot()
    safeStoreCall(() => {
      store.setQueueItems(snapshot.map(toQueueItemDto))
    })
    safeStoreCall(() => {
      store.setQueuePhase(
        snapshot.some(
          (item) =>
            item.status === 'queued' || item.status === 'loading',
        )
          ? 'running'
          : 'idle',
      )
    })
    queueDiagnosticsToFeedback()
  }

  const assertTokenCurrent = (token: OperationToken): void => {
    if (
      disposed
      || token.workspaceGeneration !== workspaceGeneration
      || token.operationId !== activeExportOperationId
    ) {
      throw new OperationCancelled()
    }
  }

  const exportService = new GlbExportService(engine, {
    ...options.exportOptions,
    assertTokenCurrent,
  })

  const selectCommittedObject = (
    uuid: ObjectUuid | null,
    shouldFrame = false,
  ): boolean => {
    const snapshot = captureSelectionSnapshot()
    let modelId: ModelId | undefined
    let selection: SelectedObjectDto | null = null
    let nextDraft: UserDataDraftState | null = null

    if (uuid !== null) {
      const object = engine.getObject(uuid)
      modelId = engine.getOwningModelId(uuid)
      if (object === undefined || modelId === undefined) {
        return false
      }
      const baseline = userDataCodec.normalize(object.userData)
      selection = toSelectedObject(modelId, object)
      nextDraft = {
        baseline,
        draft: userDataCodec.clone(baseline),
        jsonText: JSON.stringify(baseline, null, 2),
        editorMode: 'form',
        dirty: false,
        validationIssues: userDataCodec.validate(object.userData),
      }
    }

    try {
      engine.setSelection(uuid)
      if (selection === null) {
        store.clearSelection()
      } else {
        store.setSelection(selection)
        // This line is intentionally unreachable if the selection Store
        // commit fails; it prevents a target draft being paired with the old
        // selected UUID.
        store.setDraftState(nextDraft!)
      }
      store.setTransformSelectionState(
        engine.getTransformSelectionState(),
      )
    } catch (error: unknown) {
      const rollbackErrors: unknown[] = []
      try {
        engine.setSelection(snapshot.uuid)
      } catch (rollbackError: unknown) {
        rollbackErrors.push(rollbackError)
      }
      try {
        restoreSelectionSnapshot(snapshot)
      } catch (rollbackError: unknown) {
        rollbackErrors.push(rollbackError)
      }
      const failure =
        rollbackErrors.length === 0
          ? error
          : new AggregateError(
              [error, ...rollbackErrors],
              'Selection commit and rollback both failed.',
              { cause: error },
            )
      reportUserFailure(
        'selection',
        'Selection could not be changed',
        failure,
      )
      return false
    }

    if (shouldFrame && modelId !== undefined) {
      engine.frameModel(modelId)
    }
    return true
  }

  const queue = new ModelLoadQueue({
    registry,
    initialWorkspaceGeneration: workspaceGeneration,
    executor: async (
      item: LoadQueueItem,
      attempt: ResourceAttempt,
      context: ImportContext,
    ): Promise<void> => {
      await (options.beforeImportPaint ?? yieldForPaint)(context.signal)
      context.signal?.throwIfAborted()
      if (
        disposed
        || context.workspaceGeneration !== workspaceGeneration
      ) {
        throw new OperationCancelled()
      }
      const imported = await importService.import(item, attempt, context)
      if (
        disposed
        || context.workspaceGeneration !== workspaceGeneration
      ) {
        disposeUncommittedImportResources(
          imported.resources,
          engine.listModels(),
        )
        throw new OperationCancelled()
      }

      context.reportPhase('committing')
      let modelId: ModelId
      try {
        modelId = engine.registerModel(imported)
      } catch (error: unknown) {
        runCleanupActions(
          [
            () => {
              throw error
            },
            () => {
              disposeUncommittedImportResources(
                imported.resources,
                engine.listModels(),
              )
            },
          ],
          'Model registration and uncommitted cleanup both failed.',
        )
        throw error
      }

      const firstCommittedModel = engine.listModelIds().length === 1
      syncModelsAndTree()
      if (firstCommittedModel) {
        try {
          selectCommittedObject(
            imported.root.uuid as ObjectUuid,
            true,
          )
        } catch (error: unknown) {
          reportDiagnostic(error)
        }
      }

      // Registration is the transaction commit point. Presentation failures
      // after this point are diagnostics and never turn the queue item failed.
      void modelId
    },
  })
  constructionCleanup.push(() => queue.dispose())

  const unsubscribeEngine = engine.subscribe((event) => {
    syncModelsAndTree()
    syncTransformSelectionState()
    if (event.type === 'model-replaced' && store.selectedModelId === event.modelId) {
      const editorMode = store.userDataEditorMode
      const model = engine.getModel(event.modelId)
      const uuid = store.selectedUuid !== null && engine.getObject(store.selectedUuid) !== undefined
        ? store.selectedUuid : model?.root.uuid as ObjectUuid | undefined
      selectCommittedObject(uuid ?? null)
      store.userDataEditorMode = editorMode
    }
  })
  constructionCleanup.push(unsubscribeEngine)
  const unsubscribeQueue = queue.subscribe(() => {
    syncModelsAndTree()
    syncQueue()
  })
  constructionCleanup.push(unsubscribeQueue)

  const hasBlockingDraftIssue = (): boolean =>
    blockingIssue(store.validationIssues)

  const applyUserDataDraft = (epoch: number): boolean => {
    if (
      !isLifecycleCurrent(epoch)
      || store.selectedUuid === null
      || store.userDataDraft === null
      || hasBlockingDraftIssue()
    ) {
      return false
    }
    safeStoreCall(() => {
      store.setOperationFlag('isApplyingDraft', true)
    })
    if (!isLifecycleCurrent(epoch)) {
      return false
    }
    try {
      const uuid = store.selectedUuid
      const objectBeforeCommit = engine.getObject(uuid)
      if (objectBeforeCommit === undefined) {
        return false
      }
      const selectionSnapshot = captureSelectionSnapshot()
      const baselineBeforeCommit = userDataCodec.normalize(
        objectBeforeCommit.userData,
      )
      const intendedDraft = userDataCodec.clone(store.userDataDraft)

      const update = engine.stageUserDataUpdate(uuid, intendedDraft)
      if (!isLifecycleCurrent(epoch)) {
        return false
      }
      const object = engine.getObject(uuid)
      if (object === undefined) {
        return false
      }
      const baseline = userDataCodec.normalize(object.userData)
      const committedDraftState: UserDataDraftState = {
        baseline,
        draft: userDataCodec.clone(baseline),
        jsonText: JSON.stringify(baseline, null, 2),
        editorMode: selectionSnapshot.draft.editorMode,
        dirty: false,
        validationIssues: userDataCodec.validate(baseline),
      }
      const storeCommitFailures: unknown[] = []
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          if (!commitAppliedDraftToStore(committedDraftState, epoch)) {
            return false
          }
          update.commit()
          return isLifecycleCurrent(epoch)
        } catch (error: unknown) {
          storeCommitFailures.push(error)
          reportDiagnostic(error)
          if (!isLifecycleCurrent(epoch)) {
            return false
          }
        }
      }

      const recoveryFailures: unknown[] = []
      try {
        update.rollback()
      } catch (error: unknown) {
        recoveryFailures.push(error)
        reportDiagnostic(error)
        if (!isLifecycleCurrent(epoch)) {
          return false
        }
      }

      if (!isLifecycleCurrent(epoch)) {
        return false
      }
      let actualBaseline = baselineBeforeCommit
      try {
        const actualObject = engine.getObject(uuid)
        if (actualObject !== undefined) {
          actualBaseline = userDataCodec.normalize(actualObject.userData)
        }
      } catch (error: unknown) {
        recoveryFailures.push(error)
        reportDiagnostic(error)
        if (!isLifecycleCurrent(epoch)) {
          return false
        }
      }

      const recoveredDraftState: UserDataDraftState = {
        baseline: actualBaseline,
        draft: intendedDraft,
        jsonText: selectionSnapshot.draft.jsonText,
        editorMode: selectionSnapshot.draft.editorMode,
        dirty: !userDataCodec.equals(actualBaseline, intendedDraft),
        validationIssues: selectionSnapshot.draft.validationIssues,
      }
      try {
        if (!recoverAppliedDraftStore(recoveredDraftState, epoch)) {
          return false
        }
      } catch (error: unknown) {
        recoveryFailures.push(error)
        reportDiagnostic(error)
        if (!isLifecycleCurrent(epoch)) {
          return false
        }
      }

      if (!isLifecycleCurrent(epoch)) {
        return false
      }
      const failures = [
        ...storeCommitFailures,
        ...recoveryFailures,
      ]
      const commitFailure =
        failures.length === 1
          ? failures[0]
          : new AggregateError(
              failures,
              'Metadata was applied but Store commit recovery failed.',
              { cause: storeCommitFailures[0] },
            )
      reportUserFailure(
        'apply-user-data-commit',
        'Metadata changes could not be committed',
        commitFailure,
      )
      return false
    } finally {
      if (isLifecycleCurrent(epoch)) {
        safeStoreCall(() => {
          store.setOperationFlag('isApplyingDraft', false)
        })
      }
    }
  }

  const resolveDraft = async (
    reason: DraftGuardReason,
    epoch: number,
    isContextCurrent: () => boolean = () => true,
  ): Promise<boolean> => {
    if (!isLifecycleCurrent(epoch)) {
      return false
    }
    if (!store.userDataDraftDirty) {
      return true
    }
    if (
      (hasBlockingDraftIssue() && reason.kind !== 'history')
      || store.selectedUuid === null
      || store.selectedModelId === null
    ) {
      return false
    }

    const currentUuid = store.selectedUuid
    const currentModelId = store.selectedModelId
    const resolution = await confirmation.resolveDraft({
      currentUuid,
      currentModelId,
      reason,
    })
    if (
      !isLifecycleCurrent(epoch)
      || !isContextCurrent()
      || store.selectedUuid !== currentUuid
      || store.selectedModelId !== currentModelId
    ) {
      return false
    }
    if (resolution === 'cancel') {
      return false
    }
    if (resolution === 'discard') {
      const object = engine.getObject(currentUuid)
      if (object === undefined) {
        store.resetDraft()
      } else {
        const baseline = userDataCodec.normalize(object.userData)
        store.setDraftState({
          baseline,
          draft: userDataCodec.clone(baseline),
          jsonText: JSON.stringify(baseline, null, 2),
          editorMode: store.userDataEditorMode,
          dirty: false,
          validationIssues: userDataCodec.validate(baseline),
        })
      }
      return true
    }
    return applyUserDataDraft(epoch)
  }

  const requestHistory = (direction: 'undo' | 'redo'): Promise<boolean> => {
    const generation = workspaceGeneration
    const selectedUuid = store.selectedUuid
    const selectedModelId = store.selectedModelId
    const canReplay = (): boolean =>
      !disposed && generation === workspaceGeneration
      && selectedUuid === store.selectedUuid
      && selectedModelId === store.selectedModelId
      && activeExportOperationId === null
      && pendingWorkspaceClear === null && pendingModelRemoval === null
      && !store.operationFlags.isClearingWorkspace
      && !store.operationFlags.isRemovingModel
      && !engine.isTransformDragging()

    // An intention received during a drag/export must never execute later.
    if (!canReplay()) return Promise.resolve(false)
    return enqueueDraftTransaction(false, async (epoch) => {
      if (!canReplay() || !engine.getHistoryState()[direction === 'undo' ? 'canUndo' : 'canRedo']) return false
      const draftRevision = store.userDataDraftRevision
      const draftSequence = store.userDataLocalWriteSequence
      const guardCurrent = (): boolean => canReplay()
        && store.userDataDraftRevision === draftRevision
        && store.userDataLocalWriteSequence === draftSequence
      safeStoreCall(() => store.setOperationFlag('isReplayingHistory', true))
      try {
        if (!(await resolveDraft({ kind: 'history', direction }, epoch, guardCurrent))) return false
        if (!isLifecycleCurrent(epoch) || !canReplay()) return false
        const change = engine[direction]()
        if (change === null || !isLifecycleCurrent(epoch)) return false
        // Keep the current selection, but invalidate stale inspector writes and
        // refresh its baseline after the committed history operation.
        if (store.selectedUuid !== null) {
          const object = engine.getObject(store.selectedUuid)
          if (object !== undefined) {
            const baseline = userDataCodec.normalize(object.userData)
            const state: UserDataDraftState = {
              baseline, draft: userDataCodec.clone(baseline),
              jsonText: JSON.stringify(baseline, null, 2),
              editorMode: store.userDataEditorMode, dirty: false,
              validationIssues: userDataCodec.validate(baseline),
            }
            try {
              store.setDraftState(state)
            } catch (error: unknown) {
              reportDiagnostic(error)
              if (isLifecycleCurrent(epoch)) {
                store.userDataDraftRevision += 1
                store.userDataLocalWriteSequence = 0
                assignDraftStateDirectly(state, epoch)
              }
            }
          }
        }
        if (!isLifecycleCurrent(epoch)) return false
        syncModelsAndTree()
        if (!isLifecycleCurrent(epoch)) return false
        syncTransformSelectionState()
        return isLifecycleCurrent(epoch)
      } catch (error: unknown) {
        if (isLifecycleCurrent(epoch)) reportUserFailure('history', '撤销或重做未能完成', error)
        return false
      } finally {
        if (isLifecycleCurrent(epoch)) {
          safeStoreCall(() => store.setOperationFlag('isReplayingHistory', false))
        }
      }
    })
  }

  const requestSelection = async (
    uuid: ObjectUuid | null,
    epoch: number,
  ): Promise<boolean> => {
    if (!isLifecycleCurrent(epoch)) {
      return false
    }
    if (uuid === store.selectedUuid) {
      return true
    }
    if (uuid !== null && engine.getObject(uuid) === undefined) {
      return false
    }
    try {
      if (
        !(await resolveDraft({
          kind: 'selection',
          targetUuid: uuid,
        }, epoch))
      ) {
        return false
      }
    } catch (error: unknown) {
      if (!isLifecycleCurrent(epoch)) {
        return false
      }
      reportUserFailure(
        'selection-confirmation',
        'Selection confirmation failed',
        error,
      )
      throw error
    }
    if (!isLifecycleCurrent(epoch)) {
      return false
    }
    return selectCommittedObject(uuid)
  }

  const executeExport = async (scope: ExportScope): Promise<void> => {
    if (disposed) {
      throw new OperationCancelled()
    }
    if (activeExportOperationId !== null) {
      throw new Error('An export is already in progress.')
    }
    const operationId =
      `export-${++exportSequence}-${operationIdFactory()}`
    const token: OperationToken = {
      workspaceGeneration,
      operationId,
    }
    activeExportOperationId = operationId
    safeStoreCall(() => {
      store.setWorkspacePhase('exporting')
    })

    try {
      if (
        !(await enqueueDraftTransaction(
          false,
          (epoch) => resolveDraft({ kind: 'export', scope }, epoch),
        ))
      ) {
        return
      }
      assertTokenCurrent(token)
      const preflight = exportService.preflight(scope)
      if (!preflight.canExport) {
        safeStoreCall(() => {
          store.addFeedback({
            id: `export-preflight:${operationId}`,
            level: 'error',
            title: 'Export preflight failed',
            detail: preflight.errors
              .map((error) => error.userMessage)
              .join('\n'),
            persistent: true,
          })
        })
        return
      }
      if (preflight.warnings.length > 0) {
        const accepted = await confirmation.confirmExportWarnings(
          preflight.warnings,
        )
        assertTokenCurrent(token)
        if (!accepted) {
          return
        }
      }

      const artifact = await exportService.export({ scope, token })
      assertTokenCurrent(token)
      await download.download(artifact, token)
      assertTokenCurrent(token)
      engine.markExported(artifact.exportedRevisions)
      syncModelsAndTree()
    } catch (error: unknown) {
      if (
        disposed
        || token.workspaceGeneration !== workspaceGeneration
      ) {
        throw new OperationCancelled()
      }
      if (!isOperationCancelled(error)) {
        reportUserFailure(
          'export',
          'Export failed',
          error,
        )
      }
      throw error
    } finally {
      if (activeExportOperationId === operationId) {
        activeExportOperationId = null
      }
      if (!disposed) {
        safeStoreCall(() => {
          store.setWorkspacePhase(
            engine.listModelIds().length === 0 ? 'empty' : 'ready',
          )
        })
      }
    }
  }

  const removeSelectedModel = async (
    epoch: number,
  ): Promise<void> => {
    if (!isLifecycleCurrent(epoch)) {
      return
    }
    const modelId = store.selectedModelId
    if (modelId === null || engine.getModel(modelId) === undefined) {
      return
    }
    safeStoreCall(() => {
      store.setOperationFlag('isRemovingModel', true)
    })
    try {
      if (
        !(await resolveDraft(
          { kind: 'remove-model', modelId },
          epoch,
        ))
      ) {
        return
      }
      if (!isLifecycleCurrent(epoch)) {
        return
      }
      const current = engine.getModel(modelId)
      if (
        current !== undefined
        && current.contentRevision !== current.exportedRevision
      ) {
        const accepted =
          await confirmation.confirmDiscardDirtyModels([modelId])
        if (!isLifecycleCurrent(epoch) || !accepted) {
          return
        }
      }
      if (
        !isLifecycleCurrent(epoch)
        || engine.getModel(modelId) === undefined
      ) {
        return
      }

      const ids = engine.listModelIds()
      const index = ids.indexOf(modelId)
      const neighborId = ids[index + 1] ?? ids[index - 1]
      engine.removeModel(modelId)
      syncModelsAndTree()
      if (neighborId === undefined) {
        selectCommittedObject(null)
      } else {
        const neighbor = engine.getModel(neighborId)
        if (neighbor !== undefined) {
          selectCommittedObject(
            neighbor.root.uuid as ObjectUuid,
            true,
          )
        }
      }
    } catch (error: unknown) {
      if (!isLifecycleCurrent(epoch)) {
        return
      }
      reportUserFailure(
        'remove-model',
        'Model removal failed',
        error,
      )
      throw error
    } finally {
      if (isLifecycleCurrent(epoch)) {
        safeStoreCall(() => {
          store.setOperationFlag('isRemovingModel', false)
        })
      }
    }
  }

  const clearWorkspace = async (
    epoch: number,
  ): Promise<void> => {
    if (!isLifecycleCurrent(epoch)) {
      return
    }
    safeStoreCall(() => {
      store.setOperationFlag('isClearingWorkspace', true)
    })
    try {
      if (
        !(await resolveDraft(
          { kind: 'clear-workspace' },
          epoch,
        ))
      ) {
        return
      }
      if (!isLifecycleCurrent(epoch)) {
        return
      }
      const dirtyModelIds = engine
        .listModels()
        .filter(
          (model) =>
            model.contentRevision !== model.exportedRevision,
        )
        .map((model) => model.modelId)
      if (dirtyModelIds.length > 0) {
        const accepted =
          await confirmation.confirmDiscardDirtyModels(dirtyModelIds)
        if (!isLifecycleCurrent(epoch) || !accepted) {
          return
        }
      }
      if (!isLifecycleCurrent(epoch)) {
        return
      }

      workspaceGeneration += 1
      safeStoreCall(() => {
        store.setWorkspaceGeneration(workspaceGeneration)
      })
      queue.clearForWorkspaceReset(workspaceGeneration)
      try {
        engine.clearModels()
      } finally {
        syncModelsAndTree()
        syncQueue()
        safeStoreCall(() => {
          store.clearSelection()
        })
      }
    } catch (error: unknown) {
      if (!isLifecycleCurrent(epoch)) {
        return
      }
      reportUserFailure(
        'clear-workspace',
        'Workspace clearing failed',
        error,
      )
      throw error
    } finally {
      if (isLifecycleCurrent(epoch)) {
        safeStoreCall(() => {
          store.setOperationFlag('isClearingWorkspace', false)
        })
      }
    }
  }

  const requestModelRemoval = (): Promise<void> => {
    if (pendingModelRemoval !== null) {
      return pendingModelRemoval
    }
    const operation = enqueueDraftTransaction(
      undefined,
      (epoch) => removeSelectedModel(epoch),
    )
    pendingModelRemoval = operation
    void operation.then(
      () => {
        if (pendingModelRemoval === operation) {
          pendingModelRemoval = null
        }
      },
      () => {
        if (pendingModelRemoval === operation) {
          pendingModelRemoval = null
        }
      },
    )
    return operation
  }

  const requestWorkspaceClear = (): Promise<void> => {
    if (pendingWorkspaceClear !== null) {
      return pendingWorkspaceClear
    }
    const operation = enqueueDraftTransaction(
      undefined,
      (epoch) => clearWorkspace(epoch),
    )
    pendingWorkspaceClear = operation
    void operation.then(
      () => {
        if (pendingWorkspaceClear === operation) {
          pendingWorkspaceClear = null
        }
      },
      () => {
        if (pendingWorkspaceClear === operation) {
          pendingWorkspaceClear = null
        }
      },
    )
    return operation
  }

  const beforeUnloadListener = (event: BeforeUnloadEvent): void => {
    if (
      !store.userDataDraftDirty
      && !store.models.some((model) => model.isDirty)
    ) {
      return
    }
    event.preventDefault()
    event.returnValue = ''
  }
  if (beforeUnload !== undefined) {
    beforeUnload.addEventListener('beforeunload', beforeUnloadListener)
    constructionCleanup.push(() => {
      beforeUnload.removeEventListener(
        'beforeunload',
        beforeUnloadListener,
      )
    })
  }

  safeStoreCall(() => {
    store.setWorkspaceGeneration(workspaceGeneration)
  })
  syncModelsAndTree()
  syncQueue()

  const optimizationExporter = new GlbExportService(engine, {
    ...options.exportOptions,
    assertTokenCurrent: (token) => {
      if (disposed || token.workspaceGeneration !== workspaceGeneration) throw new OperationCancelled()
    },
  })
  const optimization = new OptimizationController({
    selectedModel: () => store.selectedModelId === null ? undefined : engine.getModel(store.selectedModelId),
    isBlocked: () => disposed || draftEditingBlocked() || engine.isTransformDragging(),
    hasDraft: () => store.userDataDraftDirty,
    prepare: () => enqueueDraftTransaction(false, (epoch) => {
      if (store.selectedModelId === null || draftEditingBlocked() || engine.isTransformDragging()) return false
      return resolveDraft({ kind: 'export', scope: { kind: 'model', modelId: store.selectedModelId } }, epoch)
    }),
    freeze: (model) => optimizationExporter.export({
      scope: { kind: 'model', modelId: model.modelId }, purpose: 'optimization',
      token: { workspaceGeneration, operationId: operationIdFactory() },
    }),
    parse: (data, identity, signal) => loadOptimizationResult(data, identity, signal, registry, importService),
    preview: (modelId, model) => engine.setOptimizationPreview(modelId, model),
    clearPreview: () => engine.clearOptimizationPreview(),
    setView: (view, display) => engine.setOptimizationView(view, display),
    apply: (modelId, revision) => engine.applyOptimizationPreview(modelId, revision),
    download: async (data, fileName) => {
      await download.download({ data, fileName, mimeType: 'model/gltf-binary', exportedRevisions: new Map(), warnings: [] },
        { workspaceGeneration, operationId: operationIdFactory() })
    },
  })
  const stopOptimizationWatch = watch(
    () => [store.selectedModelId, store.models, store.userDataDraftDirty, store.workspaceGeneration],
    () => optimization.syncSelection(), { flush: 'sync', immediate: true },
  )
  constructionCleanup.push(() => optimization.dispose(), stopOptimizationWatch)
  const pageLifecycle = typeof window === 'undefined' ? undefined : window
  // pagehide runs after a leave-confirmation is accepted, including BFCache.
  // Keep the workspace usable on return, but stop the local encoder session.
  const closeOptimizationOnLeave = (): void => optimization.close()
  pageLifecycle?.addEventListener('pagehide', closeOptimizationOnLeave)
  const stopOptimizationPageLifecycle = (): void => pageLifecycle?.removeEventListener('pagehide', closeOptimizationOnLeave)
  constructionCleanup.push(stopOptimizationPageLifecycle)

  return {
    store,
    optimization,
    mountViewport: (element) => {
      if (disposed) {
        return
      }
      viewport = element
      engine.mount(element)
    },
    unmountViewport: () => {
      viewport = null
    },
    resizeViewport: (width, height) => {
      if (!disposed && viewport !== null) {
        engine.resize(width, height)
      }
    },
    requestViewportSelection: async (clientX, clientY) => {
      if (disposed) {
        return false
      }
      const uuid = engine.pick(clientX, clientY)
      return enqueueDraftTransaction(
        false,
        (epoch) => requestSelection(uuid, epoch),
      )
    },
    appendFiles: (files) => {
      if (disposed || files.length === 0) {
        return
      }
      const creation = registry.create(files)
      if (!creation.ok) {
        safeStoreCall(() => {
          store.addFeedback({
            id: `batch:${creation.batchId}`,
            level: 'error',
            title: creation.error.userMessage,
            detail: creation.error.technicalMessage,
            persistent: true,
          })
        })
        return
      }
      try {
        queue.appendBatch(creation.bundle)
      } catch (error: unknown) {
        try {
          registry.release(creation.bundleId)
        } catch (cleanupError: unknown) {
          reportDiagnostic(cleanupError)
        }
        throw error
      } finally {
        syncQueue()
      }
    },
    requestSelection: (uuid) =>
      enqueueDraftTransaction(
        false,
        (epoch) => requestSelection(uuid, epoch),
      ),
    updateStructuredUserDataDraft: (value, stamp) => {
      if (
        disposed
        || draftEditingBlocked()
        || store.userDataBaseline === null
      ) {
        return false
      }
      const draft = userDataCodec.normalize(value)
      return commitLocalDraftState({
        baseline: store.userDataBaseline,
        draft,
        jsonText: JSON.stringify(draft, null, 2),
        editorMode: store.userDataEditorMode,
        dirty: !userDataCodec.equals(
          store.userDataBaseline,
          draft,
        ),
        validationIssues: userDataCodec.validate(value),
      }, stamp)
    },
    updateJsonUserDataDraft: (value, stamp) => {
      if (
        disposed
        || draftEditingBlocked()
        || store.userDataBaseline === null
      ) {
        return false
      }
      const invalidJsonState = (
        issues: UserDataValidationIssue[],
      ): boolean => commitLocalDraftState({
        baseline: store.userDataBaseline,
        draft: store.userDataDraft,
        jsonText: value,
        editorMode: 'json',
        dirty: true,
        validationIssues: issues,
      }, stamp)

      try {
        const parsed: unknown = JSON.parse(value)
        const issues = userDataCodec.validate(parsed)
        if (blockingIssue(issues)) {
          return invalidJsonState(issues)
        }
        const draft = userDataCodec.normalize(parsed)
        return commitLocalDraftState({
          baseline: store.userDataBaseline,
          draft,
          jsonText: value,
          editorMode: 'json',
          dirty: !userDataCodec.equals(
            store.userDataBaseline,
            draft,
          ),
          validationIssues: issues,
        }, stamp)
      } catch (error: unknown) {
        return invalidJsonState([jsonParseIssue(error)])
      }
    },
    updateInvalidUserDataDraft: (issues, stamp) => {
      if (
        disposed
        || draftEditingBlocked()
        || store.userDataBaseline === null
        || !issues.some((issue) => issue.severity === 'error')
      ) {
        return false
      }
      return commitLocalDraftState({
        baseline: store.userDataBaseline,
        draft: store.userDataDraft,
        jsonText: store.userDataJsonText,
        editorMode: store.userDataEditorMode,
        dirty: true,
        validationIssues: issues.map((issue) => ({ ...issue })),
      }, stamp)
    },
    requestEditorMode: (mode) =>
      enqueueDraftTransaction(false, async (epoch) => {
        try {
          if (hasBlockingDraftIssue()) {
            return false
          }
          if (
            !(await resolveDraft({
              kind: 'switch-editor-mode',
              targetMode: mode,
            }, epoch))
          ) {
            return false
          }
          if (!isLifecycleCurrent(epoch)) {
            return false
          }
          store.setDraftState({
            baseline: store.userDataBaseline,
            draft: store.userDataDraft,
            jsonText:
              store.userDataDraft === null
                ? ''
                : JSON.stringify(store.userDataDraft, null, 2),
            editorMode: mode,
            dirty: store.userDataDraftDirty,
            validationIssues: store.validationIssues,
          })
          return true
        } catch (error: unknown) {
          if (!isLifecycleCurrent(epoch)) {
            return false
          }
          reportUserFailure(
            'switch-editor-mode',
            'Editor mode could not be changed',
            error,
          )
          throw error
        }
      }),
    applyUserDataDraft: () =>
      enqueueDraftTransaction(false, (epoch) => {
        if (!isLifecycleCurrent(epoch)) {
          return false
        }
        try {
          return applyUserDataDraft(epoch)
        } catch (error: unknown) {
          if (!isLifecycleCurrent(epoch)) {
            return false
          }
          reportUserFailure(
            'apply-user-data',
            'Metadata changes could not be applied',
            error,
          )
          throw error
        }
      }),
    discardUserDataDraft: () => {
      if (disposed) {
        return
      }
      if (store.selectedUuid === null) {
        safeStoreCall(() => {
          store.resetDraft()
        })
        return
      }
      const object = engine.getObject(store.selectedUuid)
      if (object === undefined) {
        safeStoreCall(() => {
          store.resetDraft()
        })
        return
      }
      const baseline = userDataCodec.normalize(object.userData)
      safeStoreCall(() => {
        store.setDraftState({
          baseline,
          draft: userDataCodec.clone(baseline),
          jsonText: JSON.stringify(baseline, null, 2),
          editorMode: store.userDataEditorMode,
          dirty: false,
          validationIssues: userDataCodec.validate(baseline),
        })
      })
    },
    exportAll: () => executeExport({ kind: 'all' }),
    undo: () => requestHistory('undo'),
    redo: () => requestHistory('redo'),
    exportSelectedModel: async () => {
      if (store.selectedModelId === null) {
        return
      }
      await executeExport({
        kind: 'model',
        modelId: store.selectedModelId,
      })
    },
    exportModel: (modelId) =>
      executeExport({ kind: 'model', modelId }),
    removeSelectedModel: requestModelRemoval,
    clearWorkspace: requestWorkspaceClear,
    retryQueueItem: (id, dependencies) => {
      if (disposed || !store.operationAvailability.canRetryQueueItems) {
        return
      }
      try {
        queue.retry(id, dependencies)
        if (dependencies !== undefined) {
          safeStoreCall(() => store.dismissFeedback(`dependency-supplement:${id}`))
        }
      } catch (error) {
        if (!(error instanceof DependencySupplementError)) {
          throw error
        }
        safeStoreCall(() => store.addFeedback({
          id: `dependency-supplement:${id}`,
          level: 'error',
          title: '依赖文件未加入',
          detail: error.message,
          persistent: true,
        }))
      }
      syncQueue()
    },
    removeQueueItem: (id) => {
      if (disposed) {
        return
      }
      queue.remove(id)
      syncQueue()
    },
    frameAll: () => {
      if (!disposed) {
        engine.frameAll()
      }
    },
    frameSelectedModel: () => {
      if (!disposed && store.selectedModelId !== null) {
        engine.frameModel(store.selectedModelId)
      }
    },
    setTransformMode: (mode) => {
      if (disposed) {
        return
      }
      engine.setTransformMode(mode)
      safeStoreCall(() => {
        store.setTransformMode(engine.getTransformMode())
      })
    },
    resetSelectedTransform: () => {
      if (disposed || draftEditingBlocked() || engine.isTransformDragging()) {
        return false
      }
      try {
        const changed = engine.resetSelectedTransform()
        syncModelsAndTree()
        syncTransformSelectionState()
        return changed
      } catch (error: unknown) {
        reportUserFailure(
          'reset-selected-transform',
          'Selected part could not be reset',
          error,
        )
        return false
      }
    },
    setTransformInteractionEnabled: (enabled) => {
      if (!disposed) {
        engine.setTransformInteractionEnabled(enabled)
        syncTransformSelectionState()
      }
    },
    dispose: () => {
      if (disposed) {
        return
      }
      disposed = true
      lifecycleEpoch += 1
      workspaceGeneration += 1
      viewport = null
      measuredModels.clear()
      runCleanupActions(
        [
          unsubscribeQueue,
          unsubscribeEngine,
          stopOptimizationWatch,
          stopOptimizationPageLifecycle,
          () => optimization.dispose(),
          () => queue.dispose(),
          () => engine.dispose(),
          () => registry.dispose(),
          () => download.dispose(),
          () => {
            beforeUnload?.removeEventListener(
              'beforeunload',
              beforeUnloadListener,
            )
          },
          () => store.$dispose(),
        ],
        'EditorSession disposal was incomplete.',
      )
    },
  }
  } catch (error: unknown) {
    runCleanupActions(
      [
        () => {
          throw error
        },
        ...[...constructionCleanup].reverse(),
      ],
      'EditorSession construction and cleanup both failed.',
    )
    throw error
  }
}
