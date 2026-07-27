import type { JsonObject } from './json'

declare const editorIdentifierBrand: unique symbol

type BrandedIdentifier<Name extends string> = string & {
  readonly [editorIdentifierBrand]: Name
}

export type ModelId = BrandedIdentifier<'ModelId'>
export type ObjectUuid = BrandedIdentifier<'ObjectUuid'>
export type QueueItemId = BrandedIdentifier<'QueueItemId'>
export type BatchId = BrandedIdentifier<'BatchId'>
export type OperationToken = BrandedIdentifier<'OperationToken'>

export type ExportScope =
  | { readonly kind: 'workspace' }
  | { readonly kind: 'model'; readonly modelId: ModelId }
  | {
      readonly kind: 'selection'
      readonly modelId: ModelId
      readonly objectUuids: readonly ObjectUuid[]
    }

export interface EditorWarning {
  readonly code: string
  readonly message: string
  readonly path?: string
  readonly modelId?: ModelId
  readonly details?: JsonObject
}

export interface ExportArtifact {
  readonly fileName: string
  readonly mediaType: string
  readonly contents: Blob
  readonly scope: ExportScope
}

export type DraftResolution = 'save' | 'discard' | 'cancel'

export type DraftConfirmationReason =
  | 'close-editor'
  | 'clear-workspace'
  | 'remove-model'
  | 'replace-model'
  | 'switch-selection'

export interface DraftConfirmationContext {
  readonly reason: DraftConfirmationReason
  readonly dirtyModelIds: readonly ModelId[]
  readonly affectedObjectUuids?: readonly ObjectUuid[]
  readonly operationToken: OperationToken
}

export interface ModelSourceDto {
  readonly fileName: string
  readonly mediaType: string
  readonly byteLength: number
  readonly lastModified?: number
}

export interface ModelMetricsDto {
  readonly nodeCount: number
  readonly triangleCount: number
  readonly maximumTextureDimension: number
}

export interface ModelObjectDto {
  readonly uuid: ObjectUuid
  readonly modelId: ModelId
  readonly name: string
  readonly objectType: string
  readonly parentUuid: ObjectUuid | null
  readonly childUuids: readonly ObjectUuid[]
  readonly userData: JsonObject
}

export interface ModelDto {
  readonly id: ModelId
  readonly name: string
  readonly source: ModelSourceDto
  readonly rootObjectUuid: ObjectUuid
  readonly metrics: ModelMetricsDto
  readonly importedAt: string
  readonly warnings: readonly EditorWarning[]
}

export type ImportQueueStatus =
  | 'queued'
  | 'reading'
  | 'parsing'
  | 'ready'
  | 'failed'
  | 'cancelled'

export interface ImportQueueItemDto {
  readonly id: QueueItemId
  readonly batchId: BatchId
  readonly source: ModelSourceDto
  readonly status: ImportQueueStatus
  readonly modelId?: ModelId
  readonly warnings: readonly EditorWarning[]
  readonly errorMessage?: string
}

export interface ImportBatchDto {
  readonly id: BatchId
  readonly itemIds: readonly QueueItemId[]
  readonly totalBytes: number
  readonly operationToken: OperationToken
}

export interface ModelImportRequestDto {
  readonly queueItemId: QueueItemId
  readonly batchId: BatchId
  readonly source: ModelSourceDto
  readonly contents: ArrayBuffer
  readonly operationToken: OperationToken
}

export interface ModelImportResultDto {
  readonly model: ModelDto
  readonly objects: readonly ModelObjectDto[]
  readonly warnings: readonly EditorWarning[]
}
