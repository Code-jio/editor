import type {
  DraftConfirmationContext,
  DraftResolution,
  ExportArtifact,
  ModelImportRequestDto,
  ModelImportResultDto,
} from './editor'

export interface ConfirmationGateway {
  resolveDraft(context: DraftConfirmationContext): Promise<DraftResolution>
}

export interface DownloadPort {
  download(artifact: ExportArtifact): Promise<void>
}

export interface ModelImportPort {
  importModel(request: ModelImportRequestDto): Promise<ModelImportResultDto>
}
