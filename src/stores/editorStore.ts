import { defineStore } from 'pinia'
import { markRaw } from 'vue'

import type {
  FeedbackMessage,
  HistoryState,
  LoadQueueItemDto,
  ModelId,
  ModelStatistics,
  ModelSummaryDto,
  ObjectUuid,
  SceneTreeNodeDto,
  SelectedObjectDto,
  TransformMode,
  TransformSelectionState,
  UserDataDraftWriteStamp,
} from '@/types/editor'
import type { UserDataValidationIssue } from '@/types/errors'
import type { JsonArray, JsonObject, JsonValue } from '@/types/json'

export type WorkspacePhase = 'empty' | 'ready' | 'exporting'
export type QueuePhase = 'idle' | 'running'
export type UserDataEditorMode = 'form' | 'json'

export interface EditorOperationFlags {
  isApplyingDraft: boolean
  isRemovingModel: boolean
  isClearingWorkspace: boolean
  isReplayingHistory: boolean
}

export type EditorOperationFlag = keyof EditorOperationFlags

export interface EditorLayoutState {
  leftPanelWidth: number
  rightPanelWidth: number
  queueTrayOpen: boolean
}

export interface OperationAvailability {
  canUndo: boolean
  canRedo: boolean
  canAddBatch: boolean
  canSelectLoadedModels: boolean
  canApplyUserData: boolean
  canExportAll: boolean
  canExportSelected: boolean
  canRemoveSelectedModel: boolean
  canClearWorkspace: boolean
  canRetryQueueItems: boolean
  canRemoveQueueItems: boolean
  canTransformSelection: boolean
  canResetSelectedTransform: boolean
  canUseViewport: boolean
}

export interface UserDataDraftState {
  baseline: JsonObject | null
  draft: JsonObject | null
  jsonText: string
  editorMode: UserDataEditorMode
  dirty: boolean
  validationIssues: readonly UserDataValidationIssue[]
}

export interface EditorStoreState {
  workspacePhase: WorkspacePhase
  queuePhase: QueuePhase
  workspaceGeneration: number
  models: ModelSummaryDto[]
  sceneTree: SceneTreeNodeDto[]
  queueItems: LoadQueueItemDto[]
  selectedUuid: ObjectUuid | null
  selectedModelId: ModelId | null
  selectedObjectSummary: SelectedObjectDto | null
  transformMode: TransformMode
  selectedTransformable: boolean
  selectedTransformResettable: boolean
  historyState: HistoryState
  isTransformDragging: boolean
  userDataDraft: JsonObject | null
  userDataBaseline: JsonObject | null
  userDataJsonText: string
  userDataEditorMode: UserDataEditorMode
  userDataDraftDirty: boolean
  userDataDraftRevision: number
  userDataLocalWriteSequence: number
  validationIssues: UserDataValidationIssue[]
  operationFlags: EditorOperationFlags
  feedback: FeedbackMessage[]
  layout: EditorLayoutState
}

type JsonContainer = JsonArray | JsonObject

interface JsonCloneFrame {
  source: JsonContainer
  target: JsonContainer
}

interface SceneTreeCloneFrame {
  source: SceneTreeNodeDto
  target: SceneTreeNodeDto
}

const EMPTY_STATISTICS: Readonly<ModelStatistics> = Object.freeze({
  nodeCount: 0,
  meshCount: 0,
  triangleCount: 0,
  pointCount: 0,
  materialCount: 0,
  textureCount: 0,
  animationCount: 0,
})

function createInitialState(): EditorStoreState {
  return {
    workspacePhase: 'empty',
    queuePhase: 'idle',
    workspaceGeneration: 0,
    models: [],
    sceneTree: [],
    queueItems: [],
    selectedUuid: null,
    selectedModelId: null,
    selectedObjectSummary: null,
    transformMode: 'translate',
    selectedTransformable: false,
    selectedTransformResettable: false,
    historyState: { canUndo: false, canRedo: false },
    isTransformDragging: false,
    userDataDraft: null,
    userDataBaseline: null,
    userDataJsonText: '',
    userDataEditorMode: 'form',
    userDataDraftDirty: false,
    userDataDraftRevision: 0,
    userDataLocalWriteSequence: 0,
    validationIssues: [],
    operationFlags: {
      isApplyingDraft: false,
      isRemovingModel: false,
      isClearingWorkspace: false,
      isReplayingHistory: false,
    },
    feedback: [],
    layout: {
      leftPanelWidth: 300,
      rightPanelWidth: 380,
      queueTrayOpen: false,
    },
  }
}

function aggregateStatistics(
  models: readonly ModelSummaryDto[],
): ModelStatistics {
  const aggregate: ModelStatistics = { ...EMPTY_STATISTICS }

  for (const model of models) {
    aggregate.nodeCount += model.statistics.nodeCount
    aggregate.meshCount += model.statistics.meshCount
    aggregate.triangleCount += model.statistics.triangleCount
    aggregate.pointCount += model.statistics.pointCount
    aggregate.materialCount += model.statistics.materialCount
    aggregate.textureCount += model.statistics.textureCount
    aggregate.animationCount += model.statistics.animationCount
  }

  return aggregate
}

function hasSelectedModel(state: EditorStoreState): boolean {
  return (
    state.selectedModelId !== null
    && state.models.some((model) => model.modelId === state.selectedModelId)
  )
}

function getOperationAvailability(
  state: EditorStoreState,
): OperationAvailability {
  const hasModels = state.models.length > 0
  const selectedModelAvailable = hasSelectedModel(state)
  const hasSelectedObject =
    selectedModelAvailable
    && state.selectedUuid !== null
    && state.selectedObjectSummary !== null
  const isLoading = state.queuePhase === 'running'
  const isExporting = state.workspacePhase === 'exporting'
  const hasBlockingDraftIssue = state.validationIssues.some(
    (issue) => issue.severity === 'error',
  )
  const { isApplyingDraft, isRemovingModel, isClearingWorkspace, isReplayingHistory } =
    state.operationFlags
  const hasWorkspaceContent =
    hasModels || state.queueItems.length > 0 || isLoading
  const canStartVersionedOperation =
    !isLoading
    && !isExporting
    && !isApplyingDraft
    && !isRemovingModel
    && !isClearingWorkspace
    && !isReplayingHistory
  const queueActionsAvailable =
    !isExporting && !isRemovingModel && !isClearingWorkspace
  const viewportAvailable =
    !isExporting
    && !isApplyingDraft
    && !isRemovingModel
    && !isClearingWorkspace
    && !isReplayingHistory
  const transformAvailable =
    hasSelectedObject
    && state.selectedTransformable
    && viewportAvailable

  return {
    canUndo: state.historyState.canUndo && viewportAvailable && !state.isTransformDragging,
    canRedo: state.historyState.canRedo && viewportAvailable && !state.isTransformDragging,
    canAddBatch: !isExporting && !isRemovingModel && !isClearingWorkspace,
    canSelectLoadedModels: hasModels && !isClearingWorkspace,
    canApplyUserData:
      hasSelectedObject
      && state.userDataDraft !== null
      && state.userDataDraftDirty
      && !hasBlockingDraftIssue
      && !isExporting
      && !isApplyingDraft
      && !isRemovingModel
      && !isClearingWorkspace
      && !isReplayingHistory,
    canExportAll: hasModels && canStartVersionedOperation,
    canExportSelected:
      selectedModelAvailable && canStartVersionedOperation,
    canRemoveSelectedModel:
      selectedModelAvailable && canStartVersionedOperation,
    canClearWorkspace:
      hasWorkspaceContent
      && !isExporting
      && !isApplyingDraft
      && !isRemovingModel
      && !isClearingWorkspace
      && !isReplayingHistory,
    canRetryQueueItems:
      queueActionsAvailable
      && state.queueItems.some((item) => item.status === 'failed'),
    canRemoveQueueItems:
      queueActionsAvailable
      && state.queueItems.some(
        (item) =>
          item.status === 'queued'
          || item.status === 'failed'
          || item.status === 'cancelled',
      ),
    canTransformSelection: transformAvailable,
    canResetSelectedTransform:
      transformAvailable && state.selectedTransformResettable,
    canUseViewport: viewportAvailable,
  }
}

function copyModelSummary(model: ModelSummaryDto): ModelSummaryDto {
  return {
    ...model,
    ...(model.units === undefined ? {} : { units: { ...model.units } }),
    ...(model.dimensions === undefined ? {} : {
      dimensions: model.dimensions === null ? null : [...model.dimensions] as [number, number, number],
    }),
    statistics: { ...model.statistics },
  }
}

function copyQueueItem(item: LoadQueueItemDto): LoadQueueItemDto {
  return {
    ...item,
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

function cloneJsonValue(
  value: JsonValue,
  pending: JsonCloneFrame[],
): JsonValue {
  if (value === null || typeof value !== 'object') {
    return value
  }

  const target: JsonContainer = Array.isArray(value) ? [] : {}
  pending.push({
    source: value,
    target,
  })
  return target
}

function cloneJsonObject(source: JsonObject): JsonObject {
  const target: JsonObject = {}
  const pending: JsonCloneFrame[] = [{ source, target }]

  while (pending.length > 0) {
    const frame = pending.pop()

    if (frame === undefined) {
      continue
    }

    if (Array.isArray(frame.source)) {
      const targetArray = frame.target as JsonArray

      for (const value of frame.source) {
        targetArray.push(cloneJsonValue(value, pending))
      }

      continue
    }

    const targetObject = frame.target as JsonObject

    for (const key of Object.keys(frame.source)) {
      const value = frame.source[key]

      if (value !== undefined) {
        targetObject[key] = cloneJsonValue(value, pending)
      }
    }
  }

  return target
}

function cloneSceneTreeNode(source: SceneTreeNodeDto): SceneTreeNodeDto {
  return {
    ...source,
    modelStatistics:
      source.modelStatistics === undefined
        ? undefined
        : { ...source.modelStatistics },
    children: [],
  }
}

function cloneSceneTree(
  nodes: readonly SceneTreeNodeDto[],
): SceneTreeNodeDto[] {
  const clonedRoots: SceneTreeNodeDto[] = []
  const pending: SceneTreeCloneFrame[] = []

  for (const source of nodes) {
    const target = cloneSceneTreeNode(source)
    clonedRoots.push(target)
    pending.push({ source, target })
  }

  while (pending.length > 0) {
    const frame = pending.pop()

    if (frame === undefined) {
      continue
    }

    for (const sourceChild of frame.source.children) {
      const targetChild = cloneSceneTreeNode(sourceChild)
      frame.target.children.push(targetChild)
      pending.push({
        source: sourceChild,
        target: targetChild,
      })
    }
  }

  return clonedRoots
}

export const useEditorStore = defineStore('editor', {
  state: createInitialState,

  getters: {
    hasModels: (state): boolean => state.models.length > 0,
    hasDraftChanges: (state): boolean => state.userDataDraftDirty,
    hasDirtyModels: (state): boolean =>
      state.models.some((model) => model.isDirty),
    canExportAll: (state): boolean =>
      getOperationAvailability(state).canExportAll,
    canExportSelected: (state): boolean =>
      getOperationAvailability(state).canExportSelected,
    canRemoveSelectedModel: (state): boolean =>
      getOperationAvailability(state).canRemoveSelectedModel,
    canClearWorkspace: (state): boolean =>
      getOperationAvailability(state).canClearWorkspace,
    selectedModelIsDirty: (state): boolean =>
      state.selectedModelId !== null
      && (
        state.models.find(
          (model) => model.modelId === state.selectedModelId,
        )?.isDirty
        ?? false
      ),
    aggregateStatistics: (state): ModelStatistics =>
      aggregateStatistics(state.models),
    operationAvailability: (state): OperationAvailability =>
      getOperationAvailability(state),
  },

  actions: {
    setWorkspacePhase(phase: WorkspacePhase): void {
      this.workspacePhase = phase
    },

    setQueuePhase(phase: QueuePhase): void {
      this.queuePhase = phase
    },

    setWorkspaceGeneration(generation: number): void {
      this.workspaceGeneration = generation
    },

    setModels(models: readonly ModelSummaryDto[]): void {
      this.models = models.map(copyModelSummary)

      if (this.workspacePhase !== 'exporting') {
        this.workspacePhase = this.models.length > 0 ? 'ready' : 'empty'
      }

      if (
        this.selectedModelId !== null
        && !this.models.some(
          (model) => model.modelId === this.selectedModelId,
        )
      ) {
        this.clearSelection()
      }
    },

    setSceneTree(nodes: readonly SceneTreeNodeDto[]): void {
      this.sceneTree = markRaw(cloneSceneTree(nodes))
    },

    setQueueItems(items: readonly LoadQueueItemDto[]): void {
      this.queueItems = items.map(copyQueueItem)
    },

    setSelection(selection: SelectedObjectDto | null): void {
      if (
        selection === null
        || !this.models.some((model) => model.modelId === selection.modelId)
      ) {
        this.clearSelection()
        return
      }

      this.selectedUuid = selection.uuid
      this.selectedModelId = selection.modelId
      this.selectedObjectSummary = { ...selection }
      this.userDataDraftRevision += 1
      this.userDataLocalWriteSequence = 0
    },

    setTransformMode(mode: TransformMode): void {
      this.transformMode = mode
    },

    setTransformSelectionState(state: TransformSelectionState): void {
      this.selectedTransformable = state.transformable
      this.selectedTransformResettable =
        state.transformable && state.resettable
    },

    clearSelection(): void {
      this.selectedUuid = null
      this.selectedModelId = null
      this.selectedObjectSummary = null
      this.selectedTransformable = false
      this.selectedTransformResettable = false
      this.resetDraft()
    },

    /**
     * Installs an authoritative snapshot and advances the draft epoch.
     * Local editor acknowledgements must use setLocalDraftState instead.
     */
    setDraftState(draftState: UserDataDraftState): void {
      this.userDataBaseline =
        draftState.baseline === null
          ? null
          : cloneJsonObject(draftState.baseline)
      this.userDataDraft =
        draftState.draft === null ? null : cloneJsonObject(draftState.draft)
      this.userDataJsonText = draftState.jsonText
      this.userDataEditorMode = draftState.editorMode
      this.userDataDraftDirty = draftState.dirty
      this.validationIssues = draftState.validationIssues.map(
        (issue) => ({ ...issue }),
      )
      this.userDataDraftRevision += 1
      this.userDataLocalWriteSequence = 0
    },

    /**
     * Commits one causally stamped local edit without advancing authority.
     * Returning false means that a newer edit, epoch, or selection won.
     */
    setLocalDraftState(
      draftState: UserDataDraftState,
      stamp: UserDataDraftWriteStamp,
    ): boolean {
      if (
        stamp.draftRevision !== this.userDataDraftRevision
        || stamp.modelId !== this.selectedModelId
        || stamp.objectUuid !== this.selectedUuid
        || !Number.isSafeInteger(stamp.sequence)
        || stamp.sequence <= this.userDataLocalWriteSequence
      ) {
        return false
      }

      this.userDataBaseline =
        draftState.baseline === null
          ? null
          : cloneJsonObject(draftState.baseline)
      this.userDataDraft =
        draftState.draft === null ? null : cloneJsonObject(draftState.draft)
      this.userDataJsonText = draftState.jsonText
      this.userDataEditorMode = draftState.editorMode
      this.userDataDraftDirty = draftState.dirty
      this.validationIssues = draftState.validationIssues.map(
        (issue) => ({ ...issue }),
      )
      this.userDataLocalWriteSequence = stamp.sequence
      return true
    },

    resetDraft(): void {
      this.userDataDraft = null
      this.userDataBaseline = null
      this.userDataJsonText = ''
      this.userDataEditorMode = 'form'
      this.userDataDraftDirty = false
      this.validationIssues = []
      this.userDataDraftRevision += 1
      this.userDataLocalWriteSequence = 0
    },

    setOperationFlag(
      operation: EditorOperationFlag,
      active: boolean,
    ): void {
      this.operationFlags[operation] = active
    },

    addFeedback(message: FeedbackMessage): void {
      const existingIndex = this.feedback.findIndex(
        (current) => current.id === message.id,
      )
      const copy = { ...message }

      if (existingIndex === -1) {
        this.feedback.push(copy)
      } else {
        this.feedback.splice(existingIndex, 1, copy)
      }
    },

    dismissFeedback(id: string): void {
      this.feedback = this.feedback.filter((message) => message.id !== id)
    },

    updateLayout(layout: Partial<EditorLayoutState>): void {
      this.layout = {
        ...this.layout,
        ...layout,
      }
    },
  },
})
