import type { ModelImportService } from '@/services/import/ModelImportService'
import type { ResourceBundleRegistry } from '@/services/import/ResourceBundleRegistry'
import type { QueueItemId } from '@/types/editor'
import type { OptimizationIdentity } from './optimizationIdentity'

export async function loadOptimizationResult(
  data: ArrayBuffer, identity: OptimizationIdentity, signal: AbortSignal,
  registry: ResourceBundleRegistry, importer: ModelImportService,
) {
  const creation = registry.create([new File([data], 'optimization-preview.glb', { type: 'model/gltf-binary' })])
  if (!creation.ok) throw new Error(creation.error.userMessage)
  const mainFile = creation.bundle.listMainFiles()[0]!
  const attempt = creation.bundle.createAttempt(mainFile)
  try {
    return await importer.import({
      queueItemId: `optimization-${crypto.randomUUID()}` as QueueItemId,
      batchId: creation.batchId, bundleId: creation.bundleId, mainFile, format: 'glb',
      stableOrder: 0, attempt: 0, status: 'loading', phase: 'parsing', progress: null, warnings: [], error: null,
    }, attempt, {
      workspaceGeneration: 0, operationId: crypto.randomUUID(), signal, optimizationIdentity: identity,
      reportPhase: () => undefined, reportProgress: () => undefined,
    })
  } finally {
    try { attempt.dispose() } finally { registry.release(creation.bundleId) }
  }
}
