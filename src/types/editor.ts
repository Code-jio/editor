import type * as THREE from 'three'

import type { ModelFormat } from '@/services/import/importCapabilities'
import type { ModelUnitInfo } from './modelUnits'
import type { EditorError } from './errors'

export type Brand<T, Name extends string> = T & { readonly __brand: Name }

export type ModelId = Brand<string, 'ModelId'>
export type BatchId = Brand<string, 'BatchId'>
export type QueueItemId = Brand<string, 'QueueItemId'>
export type ResourceBundleId = Brand<string, 'ResourceBundleId'>
export type ResourceFileId = Brand<string, 'ResourceFileId'>
export type ObjectUuid = Brand<string, 'ObjectUuid'>

export type TransformMode = 'translate' | 'rotate' | 'scale'

export interface HistoryState {
  readonly canUndo: boolean
  readonly canRedo: boolean
}

export interface TransformSelectionState {
  readonly transformable: boolean
  readonly resettable: boolean
}

export interface OperationToken {
  workspaceGeneration: number
  operationId: string
}

export interface ModelResourceLease {
  release(): void
}

export interface ModelSource {
  batchId: BatchId
  fileName: string
  virtualPath: string
  format: ModelFormat
  byteLength: number
  units?: ModelUnitInfo
  gltfExtensions?: readonly string[]
}

export interface ModelStatistics {
  nodeCount: number
  meshCount: number
  triangleCount: number
  pointCount: number
  materialCount: number
  textureCount: number
  animationCount: number
}

export interface ModelView {
  modelId: ModelId
  instanceOrdinal: number
  source: ModelSource
  root: THREE.Object3D
  animations: THREE.AnimationClip[]
  statistics: ModelStatistics
  warnings: EditorWarning[]
  contentRevision: number
  exportedRevision: number
}

export interface ModelRecord extends ModelView {
  resourceLease: ModelResourceLease
}

export interface ModelSummaryDto {
  modelId: ModelId
  sourceName: string
  byteLength: number
  format: ModelSource['format']
  displayName: string
  rootUuid: ObjectUuid
  statistics: ModelStatistics
  warningCount: number
  contentRevision: number
  exportedRevision: number
  isDirty: boolean
  units?: ModelUnitInfo
  dimensions?: readonly [number, number, number] | null
}

export interface SceneTreeNodeDto {
  key: string
  kind: 'virtual-root' | 'object'
  modelId?: ModelId
  objectUuid?: ObjectUuid
  parentKey?: string
  label: string
  sourceName?: string
  sourceFormat?: ModelSource['format']
  sourceByteLength?: number
  modelStatistics?: ModelStatistics
  objectType?: string
  userDataKeyCount: number
  hasUserData: boolean
  isModelRoot: boolean
  isDirtyModel: boolean
  searchableText: string
  children: SceneTreeNodeDto[]
}

export type QueueItemStatus =
  | 'queued'
  | 'loading'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

export type LoadPhase =
  | 'waiting'
  | 'reading'
  | 'resolving-dependencies'
  | 'parsing'
  | 'committing'
  | 'finished'

export interface FileDescriptorDto {
  resourceFileId: ResourceFileId
  displayName: string
  virtualPath: string
  normalizedPath: string
  extension: string
  byteLength: number
}

export interface LoadQueueItem {
  queueItemId: QueueItemId
  batchId: BatchId
  bundleId: ResourceBundleId
  mainFile: FileDescriptorDto
  format: ModelSource['format']
  stableOrder: number
  attempt: number
  status: QueueItemStatus
  phase: LoadPhase
  progress: number | null
  warnings: EditorWarning[]
  error: EditorError | null
}

export interface CollectedModelResources {
  geometries: Set<THREE.BufferGeometry>
  materials: Set<THREE.Material>
  textures: Set<THREE.Texture>
  skeletons: Set<THREE.Skeleton>
}

export interface ImportedModel {
  root: THREE.Object3D
  animations: THREE.AnimationClip[]
  source: ModelSource
  statistics: ModelStatistics
  warnings: EditorWarning[]
  resources: CollectedModelResources
}

export interface BatchAppendResult {
  batchId: BatchId
  queuedItemIds: QueueItemId[]
  unrecognizedFiles: string[]
  warnings: EditorWarning[]
}

export interface EditorWarning {
  code: string
  message: string
  modelId?: ModelId
  objectUuid?: ObjectUuid
  queueItemId?: QueueItemId
  resourcePath?: string
}

export type EngineEvent =
  | { type: 'history-changed' }
  | { type: 'transform-interaction-changed'; dragging: boolean }
  | { type: 'model-added'; modelId: ModelId }
  | { type: 'model-removed'; modelId: ModelId }
  | { type: 'model-replaced'; modelId: ModelId; contentRevision: number }
  | { type: 'selection-rendered'; uuid: ObjectUuid | null }
  | {
      type: 'object-transformed'
      uuid: ObjectUuid
      modelId: ModelId
      contentRevision: number
    }
  | { type: 'webgl-context-lost' }
  | { type: 'webgl-context-restored' }

export type QueueEvent =
  | { type: 'batch-added'; batchId: BatchId }
  | { type: 'item-updated'; queueItemId: QueueItemId }
  | { type: 'idle' }

export type LoadQueueItemDto = Omit<LoadQueueItem, 'mainFile'> & {
  mainFileName: string
  mainFileSize: number
}

export interface SelectedObjectDto {
  uuid: ObjectUuid
  modelId: ModelId
  name: string
  objectType: string
  hierarchyPath: string
}

export interface UserDataEditStamp {
  draftRevision: number
  sequence: number
}

export interface UserDataDraftWriteStamp extends UserDataEditStamp {
  modelId: ModelId
  objectUuid: ObjectUuid
}

export interface UserDataUpdateResult {
  changed: boolean
  modelId: ModelId
  contentRevision: number
}

export interface FeedbackMessage {
  id: string
  level: 'success' | 'warning' | 'error'
  title: string
  detail?: string
  persistent: boolean
}

export type ExportScope =
  | { kind: 'all' }
  | { kind: 'model'; modelId: ModelId }

export interface ExportRequest {
  scope: ExportScope
  token: OperationToken
  purpose?: 'optimization'
}

export interface ExportArtifact {
  fileName: string
  data: ArrayBuffer
  mimeType: 'model/gltf-binary'
  exportedRevisions: ReadonlyMap<ModelId, number>
  warnings: EditorWarning[]
}

export interface ExportPreflightResult {
  scope: ExportScope
  modelIds: ModelId[]
  errors: EditorError[]
  warnings: EditorWarning[]
  canExport: boolean
}

export interface ExportModelSource {
  listModels(): readonly ModelView[]
  getModel(modelId: ModelId): ModelView | undefined
}

export interface GlbExportService {
  preflight(scope: ExportScope): ExportPreflightResult
  export(request: ExportRequest): Promise<ExportArtifact>
}

export type DraftResolution = 'apply' | 'discard' | 'cancel'

export type DraftConfirmationReason =
  | { kind: 'history'; direction: 'undo' | 'redo' }
  | { kind: 'selection'; targetUuid: ObjectUuid | null }
  | { kind: 'export'; scope: ExportScope }
  | { kind: 'remove-model'; modelId: ModelId }
  | { kind: 'clear-workspace' }
  | { kind: 'switch-editor-mode'; targetMode: 'form' | 'json' }

export interface DraftConfirmationContext {
  currentUuid: ObjectUuid
  currentModelId: ModelId
  reason: DraftConfirmationReason
}
