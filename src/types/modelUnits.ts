import type { ModelFormat } from '@/services/import/importCapabilities'

export type SourceUnit = 'um' | 'mm' | 'cm' | 'm' | 'km' | 'in' | 'ft'

export interface ModelUnitInfo {
  readonly sourceUnit: string
  readonly metersPerUnit: number
  readonly origin: 'file' | 'user' | 'assumed'
  readonly workspaceUnit: 'm'
  readonly note?: string
}

export interface ImportUnitRequest {
  readonly fileName: string
  readonly format: ModelFormat
  /** Axis-aligned dimensions in the parsed model's current units. */
  readonly dimensions: readonly [number, number, number]
  readonly batchId?: string
}

export type ResolveImportUnit = (
  request: ImportUnitRequest,
  signal?: AbortSignal,
) => Promise<SourceUnit | null>
