import { createPinia, type Pinia } from 'pinia'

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
import type { ResourceAttempt } from '@/services/import/ResourceBundle'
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

type EditorStore = ReturnType<typeof useEditorStore>
type DiagnosticReporter = (error: unknown) => void

interface SelectionTransactionSnapshot {
  readonly uuid: ObjectUuid | null
  readonly modelId: ModelId | null
  readonly summary: SelectedObjectDto | null
  readonly draft: UserDataDraftState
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
}

export interface EditorSession {
  readonly store: EditorStore
  mountViewport(element: HTMLElement): void
  unmountViewport(): void
  resizeViewport(width: number, height: number): void
  requestViewportSelection(
    clientX: number,
    clientY: number,
  ): Promise<boolean>
  appendFiles(files: readonly File[]): void
  requestSelection(uuid: ObjectUuid | null): Promise<boolean>
  updateStructuredUserDataDraft(value: JsonObject): void
  updateJsonUserDataDraft(value: string): void
  requestEditorMode(mode: 'form' | 'json'): Promise<boolean>
  applyUserDataDraft(): Promise<boolean>
  discardUserDataDraft(): void
  exportAll(): Promise<void>
  exportSelectedModel(): Promise<void>
  exportModel(modelId: ModelId): Promise<void>
  removeSelectedModel(): Promise<void>
  clearWorkspace(): Promise<void>
  retryQueueItem(id: QueueItemId): void
  removeQueueItem(id: QueueItemId): void
  frameAll(): void
  frameSelectedModel(): void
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
    materialCount: model.statistics.materialCount,
    textureCount: model.statistics.textureCount,
    animationCount: model.statistics.animationCount,
  }
}

function toModelSummary(model: ModelView): ModelSummaryDto {
  const rootName = model.root.name.trim()
  return {
    modelId: model.modelId,
    sourceName: model.source.fileName,
    format: model.source.format,
    displayName:
      rootName.length > 0 ? rootName : model.source.fileName,
    rootUuid: model.root.uuid as ObjectUuid,
    statistics: copyStatistics(model),
    warningCount: model.warnings.length,
    contentRevision: model.contentRevision,
    exportedRevision: model.exportedRevision,
    isDirty: model.contentRevision !== model.exportedRevision,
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

function safeTechnicalMessage(error: unknown): string {
  let message =
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : 'Unknown operation failure.'
  if (error instanceof AggregateError) {
    const causes = error.errors.map((cause) =>
      cause instanceof Error
        ? `${cause.name}: ${cause.message}`
        : 'Unknown cleanup failure.',
    )
    message += ` Causes: ${causes.join('; ')}`
  }
  return message.slice(0, 2_000)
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
  const importService = new ModelImportService(options.importOptions)
  const engine = new EditorEngine({
    ...options.engineOptions,
    diagnosticReporter: reportDiagnostic,
  })
  constructionCleanup.push(() => engine.dispose())
  const operationIdFactory =
    options.operationIdFactory ?? (() => crypto.randomUUID())

  let workspaceGeneration = 0
  let exportSequence = 0
  let activeExportOperationId: string | null = null
  let feedbackSequence = 0
  let disposed = false
  let viewport: HTMLElement | null = null

  const safeStoreCall = (action: () => void): void => {
    try {
      action()
    } catch (error: unknown) {
      reportDiagnostic(error)
    }
  }

  const reportUserFailure = (
    operation: string,
    title: string,
    error: unknown,
  ): void => {
    reportDiagnostic(error)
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
      ],
      'Selection Store rollback was incomplete.',
    )
  }

  const syncModelsAndTree = (): void => {
    const models = engine.listModels()
    safeStoreCall(() => {
      store.setModels(models.map(toModelSummary))
    })
    safeStoreCall(() => {
      store.setSceneTree(projectSceneTree(models).nodes)
    })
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

  const unsubscribeEngine = engine.subscribe(() => {
    syncModelsAndTree()
  })
  constructionCleanup.push(unsubscribeEngine)
  const unsubscribeQueue = queue.subscribe(() => {
    syncModelsAndTree()
    syncQueue()
  })
  constructionCleanup.push(unsubscribeQueue)

  const hasBlockingDraftIssue = (): boolean =>
    blockingIssue(store.validationIssues)

  const applyUserDataDraft = async (): Promise<boolean> => {
    if (
      store.selectedUuid === null
      || store.userDataDraft === null
      || hasBlockingDraftIssue()
    ) {
      return false
    }
    safeStoreCall(() => {
      store.setOperationFlag('isApplyingDraft', true)
    })
    try {
      const uuid = store.selectedUuid
      engine.updateUserData(uuid, store.userDataDraft)
      const object = engine.getObject(uuid)
      if (object === undefined) {
        return false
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
      syncModelsAndTree()
      return true
    } finally {
      safeStoreCall(() => {
        store.setOperationFlag('isApplyingDraft', false)
      })
    }
  }

  const resolveDraft = async (
    reason:
      | { kind: 'selection'; targetUuid: ObjectUuid | null }
      | { kind: 'export'; scope: ExportScope }
      | { kind: 'remove-model'; modelId: ModelId }
      | { kind: 'clear-workspace' }
      | {
          kind: 'switch-editor-mode'
          targetMode: 'form' | 'json'
        },
  ): Promise<boolean> => {
    if (!store.userDataDraftDirty) {
      return true
    }
    if (
      hasBlockingDraftIssue()
      || store.selectedUuid === null
      || store.selectedModelId === null
    ) {
      return false
    }

    const resolution = await confirmation.resolveDraft({
      currentUuid: store.selectedUuid,
      currentModelId: store.selectedModelId,
      reason,
    })
    if (resolution === 'cancel') {
      return false
    }
    if (resolution === 'discard') {
      const object = engine.getObject(store.selectedUuid)
      if (object === undefined) {
        safeStoreCall(() => {
          store.resetDraft()
        })
      } else {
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
      }
      return true
    }
    return applyUserDataDraft()
  }

  const requestSelection = async (
    uuid: ObjectUuid | null,
  ): Promise<boolean> => {
    if (disposed) {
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
        }))
      ) {
        return false
      }
    } catch (error: unknown) {
      reportUserFailure(
        'selection-confirmation',
        'Selection confirmation failed',
        error,
      )
      throw error
    }
    return selectCommittedObject(uuid)
  }

  const executeExport = async (scope: ExportScope): Promise<void> => {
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
      if (!(await resolveDraft({ kind: 'export', scope }))) {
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
      if (!(error instanceof OperationCancelled)) {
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
      safeStoreCall(() => {
        store.setWorkspacePhase(
          engine.listModelIds().length === 0 ? 'empty' : 'ready',
        )
      })
    }
  }

  const removeSelectedModel = async (): Promise<void> => {
    const modelId = store.selectedModelId
    if (modelId === null || engine.getModel(modelId) === undefined) {
      return
    }
    safeStoreCall(() => {
      store.setOperationFlag('isRemovingModel', true)
    })
    try {
      if (!(await resolveDraft({ kind: 'remove-model', modelId }))) {
        return
      }
      const current = engine.getModel(modelId)
      if (
        current !== undefined
        && current.contentRevision !== current.exportedRevision
        && !(await confirmation.confirmDiscardDirtyModels([modelId]))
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
      reportUserFailure(
        'remove-model',
        'Model removal failed',
        error,
      )
      throw error
    } finally {
      safeStoreCall(() => {
        store.setOperationFlag('isRemovingModel', false)
      })
    }
  }

  const clearWorkspace = async (): Promise<void> => {
    safeStoreCall(() => {
      store.setOperationFlag('isClearingWorkspace', true)
    })
    try {
      if (!(await resolveDraft({ kind: 'clear-workspace' }))) {
        return
      }
      const dirtyModelIds = engine
        .listModels()
        .filter(
          (model) =>
            model.contentRevision !== model.exportedRevision,
        )
        .map((model) => model.modelId)
      if (
        dirtyModelIds.length > 0
        && !(await confirmation.confirmDiscardDirtyModels(dirtyModelIds))
      ) {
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
      reportUserFailure(
        'clear-workspace',
        'Workspace clearing failed',
        error,
      )
      throw error
    } finally {
      safeStoreCall(() => {
        store.setOperationFlag('isClearingWorkspace', false)
      })
    }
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

  return {
    store,
    mountViewport: (element) => {
      viewport = element
      engine.mount(element)
    },
    unmountViewport: () => {
      viewport = null
    },
    resizeViewport: (width, height) => {
      if (viewport !== null) {
        engine.resize(width, height)
      }
    },
    requestViewportSelection: async (clientX, clientY) =>
      requestSelection(engine.pick(clientX, clientY)),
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
    requestSelection,
    updateStructuredUserDataDraft: (value) => {
      if (store.userDataBaseline === null) {
        return
      }
      const draft = userDataCodec.normalize(value)
      safeStoreCall(() => {
        store.setDraftState({
          baseline: store.userDataBaseline,
          draft,
          jsonText: JSON.stringify(draft, null, 2),
          editorMode: store.userDataEditorMode,
          dirty: !userDataCodec.equals(
            store.userDataBaseline!,
            draft,
          ),
          validationIssues: userDataCodec.validate(value),
        })
      })
    },
    updateJsonUserDataDraft: (value) => {
      if (store.userDataBaseline === null) {
        return
      }
      try {
        const parsed: unknown = JSON.parse(value)
        const issues = userDataCodec.validate(parsed)
        if (blockingIssue(issues)) {
          safeStoreCall(() => {
            store.setJsonDraft(value, issues, true)
          })
          return
        }
        const draft = userDataCodec.normalize(parsed)
        safeStoreCall(() => {
          store.setDraftState({
            baseline: store.userDataBaseline,
            draft,
            jsonText: value,
            editorMode: 'json',
            dirty: !userDataCodec.equals(
              store.userDataBaseline!,
              draft,
            ),
            validationIssues: issues,
          })
        })
      } catch (error: unknown) {
        safeStoreCall(() => {
          store.setJsonDraft(value, [jsonParseIssue(error)], true)
        })
      }
    },
    requestEditorMode: async (mode) => {
      try {
        if (hasBlockingDraftIssue()) {
          return false
        }
        if (
          !(await resolveDraft({
            kind: 'switch-editor-mode',
            targetMode: mode,
          }))
        ) {
          return false
        }
        safeStoreCall(() => {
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
        })
        return true
      } catch (error: unknown) {
        reportUserFailure(
          'switch-editor-mode',
          'Editor mode could not be changed',
          error,
        )
        throw error
      }
    },
    applyUserDataDraft: async () => {
      try {
        return await applyUserDataDraft()
      } catch (error: unknown) {
        reportUserFailure(
          'apply-user-data',
          'Metadata changes could not be applied',
          error,
        )
        throw error
      }
    },
    discardUserDataDraft: () => {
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
    removeSelectedModel,
    clearWorkspace,
    retryQueueItem: (id) => {
      queue.retry(id)
      syncQueue()
    },
    removeQueueItem: (id) => {
      queue.remove(id)
      syncQueue()
    },
    frameAll: () => {
      engine.frameAll()
    },
    frameSelectedModel: () => {
      if (store.selectedModelId !== null) {
        engine.frameModel(store.selectedModelId)
      }
    },
    dispose: () => {
      if (disposed) {
        return
      }
      disposed = true
      workspaceGeneration += 1
      viewport = null
      runCleanupActions(
        [
          unsubscribeQueue,
          unsubscribeEngine,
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
