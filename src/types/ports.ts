import type {
  DraftConfirmationContext,
  DraftResolution,
  EditorWarning,
  ExportArtifact,
  ModelId,
  OperationToken,
} from './editor'

export interface ConfirmationGateway {
  resolveDraft(context: DraftConfirmationContext): Promise<DraftResolution>
  confirmDiscardDirtyModels(modelIds: readonly ModelId[]): Promise<boolean>
  confirmExportWarnings(warnings: readonly EditorWarning[]): Promise<boolean>
}

export interface DownloadPort {
  download(artifact: ExportArtifact, token: OperationToken): Promise<void>
  dispose(): void
}
