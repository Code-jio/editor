import { createPinia } from 'pinia'
import type * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { createEditorSession } from '@/editor/createEditorSession'
import type { AdapterInput } from '@/services/import/adapters/ModelImportAdapter'
import { PointCloudImportAdapter } from '@/services/import/adapters/PointCloudImportAdapter'

describe('metadata sidecar failure after model parsing', () => {
  it.each(['invalid JSON', 'unreadable file'])('cleans up %s imports and continues the real import queue', async (failure) => {
    const adapter = new PointCloudImportAdapter()
    const parsed = new Map<string, {
      root: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>
      disposeGeometry: ReturnType<typeof vi.spyOn>
      disposeMaterial: ReturnType<typeof vi.spyOn>
      disposeAttempt: ReturnType<typeof vi.spyOn>
      attempt: AdapterInput['attempt']
    }>()
    const createdUrls: string[] = []
    const revokedUrls: string[] = []
    const stages: string[] = []
    const session = createEditorSession({
      pinia: createPinia(),
      importOptions: {
        adapters: [{
          formats: adapter.formats,
          async parse(input) {
            // Exercise the real ResourceAttempt URL lease as well as geometry
            // ownership. The adapter and ModelImportService remain real.
            input.attempt.resolve(input.item.mainFile.displayName)
            const disposeAttempt = vi.spyOn(input.attempt, 'dispose')
            const result = await adapter.parse(input)
            const root = result.root as THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>
            parsed.set(input.item.mainFile.displayName, {
              root, attempt: input.attempt, disposeAttempt,
              disposeGeometry: vi.spyOn(root.geometry, 'dispose'),
              disposeMaterial: vi.spyOn(root.material, 'dispose'),
            })
            stages.push(`parsed:${input.item.mainFile.displayName}`)
            return result
          },
        }],
      },
      registryOptions: {
        fileReader: {
          readAsArrayBuffer: (file) => file.arrayBuffer(),
          async readAsText(file) {
            stages.push(`read:${file.name}`)
            if (file.name === 'bad.xyz.userdata.json' && failure === 'unreadable file') {
              throw new DOMException('The selected sidecar cannot be read.', 'NotReadableError')
            }
            return file.text()
          },
        },
        objectUrls: {
          createObjectURL(blob) {
            const url = URL.createObjectURL(blob)
            createdUrls.push(url)
            return url
          },
          revokeObjectURL(url) {
            revokedUrls.push(url)
            URL.revokeObjectURL(url)
          },
        },
      },
    })
    try {
      session.appendFiles([
        new File(['0 0 0 255 0 0\n1 0 0 0 255 0\n'], 'bad.xyz'),
        new File([failure === 'invalid JSON' ? '{"assetId":' : '{"assetId":"BAD"}'], 'bad.xyz.userdata.json'),
        new File(['0 0 0\n0 1 0\n'], 'good.xyz'),
        new File(['{"assetId":"SURVEY-42","owner":{"team":"测绘"}}'], 'good.xyz.userdata.json'),
      ])
      await vi.waitFor(() => {
        expect(session.store.queueItems).toHaveLength(2)
        expect(session.store.queuePhase).toBe('idle')
      })

      const failed = parsed.get('bad.xyz')!
      const succeeded = parsed.get('good.xyz')!
      expect(stages).toEqual([
        'parsed:bad.xyz', 'read:bad.xyz.userdata.json',
        'parsed:good.xyz', 'read:good.xyz.userdata.json',
      ])
      expect(session.store.queueItems.map((item) => item.status)).toEqual(['failed', 'succeeded'])
      expect(session.store.queueItems[0]!.error).toMatchObject({
        code: 'INVALID_USER_DATA', resourcePath: 'bad.xyz.userdata.json',
      })
      expect(failed.disposeGeometry).toHaveBeenCalledOnce()
      expect(failed.disposeMaterial).toHaveBeenCalledOnce()
      expect(failed.disposeAttempt).toHaveBeenCalledOnce()
      expect(() => failed.attempt.readMainAsText()).toThrow()
      expect(failed.root.parent).toBeNull()
      expect(failed.root.userData).toMatchObject({ pointCloud: { pointCount: 2 } })
      expect(failed.root.userData).not.toHaveProperty('assetId')

      // No failed root reaches the engine model layer; the next valid import
      // retains ownership and receives its business userData through the service.
      expect(session.store.models).toHaveLength(1)
      expect(session.store.models[0]!.sourceName).toBe('good.xyz')
      expect(session.store.models[0]!.rootUuid).toBe(succeeded.root.uuid)
      expect(succeeded.root.parent).not.toBeNull()
      expect(succeeded.root.userData).toMatchObject({
        pointCloud: { pointCount: 2 }, assetId: 'SURVEY-42', owner: { team: '测绘' },
      })
      expect(succeeded.disposeGeometry).not.toHaveBeenCalled()
      expect(succeeded.disposeMaterial).not.toHaveBeenCalled()
      expect(succeeded.disposeAttempt).toHaveBeenCalledOnce()
      expect(createdUrls).toHaveLength(2)
      expect(revokedUrls).toEqual(createdUrls)

      session.dispose()
      expect(succeeded.disposeGeometry).toHaveBeenCalledOnce()
      expect(succeeded.disposeMaterial).toHaveBeenCalledOnce()
      expect(failed.disposeGeometry).toHaveBeenCalledOnce()
      expect(failed.disposeMaterial).toHaveBeenCalledOnce()
      expect(revokedUrls).toEqual(createdUrls)
    } finally {
      session.dispose()
      vi.restoreAllMocks()
    }
  })
})
