import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { disposeCollectedModelResources } from '@/editor/ResourceRegistry'
import { GlbExportService } from '@/services/export/GlbExportService'
import { ModelImportService } from '@/services/import/ModelImportService'
import { createResourceBundle } from '@/services/import/ResourceBundle'
import type { BatchId, ImportedModel, LoadQueueItem, ModelId, ModelView, QueueItemId, ResourceBundleId } from '@/types/editor'
import { analyzeModel } from '@/utils/modelStatistics'

describe('point-cloud metadata and GLB round trip', () => {
  it('preserves object metadata, attribute values and source origin with a consistent point display', async () => {
    const root = new THREE.Group()
    root.name = 'Survey'
    root.userData = { assetId: 'survey-7', tags: ['点云', 'registered'], status: { inspected: true } }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.125, 0.5, 1, 2, 1, 0], 3))
    geometry.setAttribute('_intensity', new THREE.Uint16BufferAttribute([65535, 1234, 0], 1))
    geometry.setAttribute('_classification', new THREE.Uint8BufferAttribute([2, 6, 255], 1))
    geometry.setAttribute('_source_id_words', new THREE.Uint16BufferAttribute([65535, 65535, 1, 256, 0, 0], 2))
    geometry.userData = { fields: { _source_id_words: { encoding: 'uint32-le-uint16', components: 2 } } }
    const points = new THREE.Points(geometry, new THREE.PointsMaterial({ size: 0.05, sizeAttenuation: true }))
    points.name = 'SurveyPoints'
    points.position.set(500_000, 4_000_000, 125)
    points.userData = { sensor: 'scanner-3', origin: [500_000, 4_000_000, 125] }
    root.add(points)
    const originalRootData = structuredClone(root.userData)
    const originalPointData = structuredClone(points.userData)
    const analysis = analyzeModel(root, [])
    const id = 'model-points' as ModelId
    const model: ModelView = {
      modelId: id, instanceOrdinal: 1, root, animations: [], statistics: analysis.statistics,
      warnings: [], contentRevision: 1, exportedRevision: 0,
      source: { batchId: 'points-batch' as BatchId, fileName: 'survey.ply', virtualPath: 'survey.ply', format: 'ply', byteLength: 64 },
    }
    let reloaded: ImportedModel | undefined
    let bundle: ReturnType<typeof createResourceBundle> | undefined
    try {
      const artifact = await new GlbExportService({ listModels: () => [model], getModel: () => model }).export({
        scope: { kind: 'model', modelId: id }, token: { workspaceGeneration: 1, operationId: 'point-export' },
      })
      expect(artifact.exportedRevisions.get(id)).toBe(1)
      expect(root.userData).toEqual(originalRootData)
      expect(points.userData).toEqual(originalPointData)
      expect(points.material.size).toBe(0.05)
      bundle = createResourceBundle({
        bundleId: 'point-roundtrip-bundle' as ResourceBundleId, batchId: 'point-roundtrip-batch' as BatchId,
        files: [new File([artifact.data], artifact.fileName)],
      })
      const main = bundle.listMainFiles()[0]!
      const item: LoadQueueItem = {
        queueItemId: 'point-roundtrip-queue' as QueueItemId, bundleId: bundle.bundleId, batchId: bundle.batchId,
        mainFile: main, format: 'glb', stableOrder: 0, attempt: 0, status: 'loading', phase: 'reading',
        progress: null, warnings: [], error: null,
      }
      reloaded = await new ModelImportService().import(item, bundle.createAttempt(main), {
        workspaceGeneration: 1, operationId: 'point-reimport', reportPhase: () => undefined, reportProgress: () => undefined,
      })
      expect(reloaded.statistics).toMatchObject({ pointCount: 3, meshCount: 0, triangleCount: 0 })
      expect(reloaded.root.getObjectByName('Survey')!.userData).toMatchObject(originalRootData)
      const result = reloaded.root.getObjectByName('SurveyPoints') as THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>
      expect(result).toBeInstanceOf(THREE.Points)
      expect(result.userData).toMatchObject(originalPointData)
      expect(result.geometry.userData).toEqual(geometry.userData)
      expect(result.position.toArray()).toEqual(points.position.toArray())
      expect(result.material.size).toBe(3)
      expect(result.material.sizeAttenuation).toBe(false)
      for (const name of ['position', '_intensity', '_classification', '_source_id_words']) {
        const before = geometry.getAttribute(name)
        const after = result.geometry.getAttribute(name)
        expect(after.count).toBe(before.count)
        expect(after.itemSize).toBe(before.itemSize)
        expect(after.normalized).toBe(before.normalized)
        for (let index = 0; index < before.count; index += 1) {
          for (let component = 0; component < before.itemSize; component += 1) {
            expect(after.getComponent(index, component)).toBe(before.getComponent(index, component))
          }
        }
      }
      const recoveredWords = result.geometry.getAttribute('_source_id_words')
      expect(recoveredWords.getX(0) + recoveredWords.getY(0) * 65536).toBe(0xffffffff)
    } finally {
      if (reloaded !== undefined) disposeCollectedModelResources(reloaded.resources)
      bundle?.release()
      disposeCollectedModelResources(analysis.resources)
    }
  })
})
