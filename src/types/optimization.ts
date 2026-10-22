export type OptimizationView = 'original' | 'result' | 'split'
export type OptimizationDisplay = 'material' | 'wireframe' | 'vertices'

export interface OptimizationParameters {
  simplifyRatio: number
  simplifyError: number
  minPoints: number
  weldTolerance: number
  dracoEnabled: boolean
  dracoPositionBits: number
  textureFormat: 'keep' | 'webp' | 'ktx2'
  textureMaxSize: number
  textureQuality: number
  ktx2Mode: 'uastc' | 'etc1s'
  ktx2Quality: number
}

export const optimizationDefaults: OptimizationParameters = {
  simplifyRatio: 0.75, simplifyError: 0.001, minPoints: 100,
  weldTolerance: 0.001, dracoEnabled: true, dracoPositionBits: 14,
  textureFormat: 'keep', textureMaxSize: 2048, textureQuality: 80,
  ktx2Mode: 'uastc', ktx2Quality: 128,
}

export interface OptimizationStatistics {
  vertices: number
  triangles: number
  points: number
  lines: number
  materials: number
  textures: number
  textureBytes: number
}

export interface OptimizationResult {
  byteLength: number
  sha256: string
  identity: Record<string, string>
  before: OptimizationStatistics
  after: OptimizationStatistics
  warnings: string[]
}

export interface OptimizationState {
  status: 'idle' | 'connecting' | 'freezing' | 'running' | 'ready' | 'stale' | 'error'
  stage: string
  error: string | null
  modelName: string
  eligible: boolean
  unavailableReason: string | null
  ktx2Available: boolean
  baselineBytes: number | null
  baselineRevision: number | null
  result: OptimizationResult | null
  view: OptimizationView
  display: OptimizationDisplay
  autoPreview: boolean
  applied: boolean
}

export interface OptimizationJob {
  jobId: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
  stage: string
  error?: string
  result?: OptimizationResult
}
