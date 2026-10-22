import { createPinia } from 'pinia'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { describe, expect, it, vi } from 'vitest'

import gltfUrl from '../fixtures/generated/gltf/model.gltf?url'
import meshUrl from '../fixtures/generated/gltf/mesh.bin?url'
import textureUrl from '../fixtures/generated/gltf/textures/checker.png?url'
import triangleUrl from '../fixtures/generated/triangle.glb?url'
import { createEditorSession } from '@/editor/createEditorSession'
import { disposeCollectedModelResources } from '@/editor/ResourceRegistry'
import type { ExportArtifact, SceneTreeNodeDto } from '@/types/editor'
import { collectModelResources } from '@/utils/modelStatistics'

async function fixture(url: string, name: string): Promise<File> {
  const response = await fetch(url)
  return new File([await response.arrayBuffer()], name)
}

describe('real dependency recovery session', () => {
  it('repairs one task in stages, preserves another model draft, and exports edited extras through the real GLB loader', async () => {
    const [safe, main, mesh, texture] = await Promise.all([
      fixture(triangleUrl, 'safe.glb'), fixture(gltfUrl, 'recover.gltf'),
      fixture(meshUrl, 'mesh.bin'), fixture(textureUrl, 'checker.png'),
    ])
    const downloads: ExportArtifact[] = []
    const created: string[] = []
    const revoked: string[] = []
    const session = createEditorSession({
      pinia: createPinia(),
      confirmation: {
        resolveDraft: async () => 'cancel',
        confirmDiscardDirtyModels: async () => true,
        confirmExportWarnings: async () => true,
      },
      download: { download: async (artifact) => { downloads.push(artifact) }, dispose() {} },
      registryOptions: {
        objectUrls: {
          createObjectURL(blob) {
            const url = URL.createObjectURL(blob)
            created.push(url)
            return url
          },
          revokeObjectURL(url) {
            revoked.push(url)
            URL.revokeObjectURL(url)
          },
        },
      },
    })
    try {
      session.appendFiles([safe, main])
      await vi.waitFor(() => expect(session.store.queuePhase).toBe('idle'))
      expect(session.store.models).toHaveLength(1)
      const selected = session.store.selectedObjectSummary!
      session.updateJsonUserDataDraft('{"keepDraft":true}', {
        modelId: selected.modelId, objectUuid: selected.uuid,
        draftRevision: session.store.userDataDraftRevision, sequence: 1,
      })
      const task = () => session.store.queueItems.find((item) => item.mainFileName === 'recover.gltf')!
      const id = task().queueItemId
      expect(task().error?.code).toBe('MISSING_DEPENDENCY')

      session.retryQueueItem(id, [mesh])
      await vi.waitFor(() => expect(task().error?.resourcePath).toContain('checker.png'))
      const attempt = task().attempt
      session.retryQueueItem(id, [texture, mesh])
      expect(task().attempt).toBe(attempt)
      expect(session.store.feedback.at(-1)?.detail).toContain('已存在')
      session.retryQueueItem(id, [texture])
      await vi.waitFor(() => expect(task().status).toBe('succeeded'))
      expect(session.store.models).toHaveLength(2)
      expect(session.store.selectedUuid).toBe(selected.uuid)
      expect(session.store.userDataJsonText).toBe('{"keepDraft":true}')
      expect(session.store.userDataDraftDirty).toBe(true)
      expect(session.store.feedback.some((item) => item.id.startsWith('dependency-supplement:'))).toBe(false)
      expect([...revoked].sort()).toEqual([...created].sort())
      expect(new Set(revoked).size).toBe(revoked.length)

      await session.applyUserDataDraft()
      const recovered = session.store.models.find((model) => model.sourceName === 'recover.gltf')!
      const pending: SceneTreeNodeDto[] = [...session.store.sceneTree]
      let child: SceneTreeNodeDto | undefined
      while (pending.length > 0) {
        const node = pending.pop()!
        if (node.modelId === recovered.modelId && node.label === 'Triangle') child = node
        pending.push(...node.children)
      }
      expect(child?.objectUuid).toBeDefined()
      await session.requestSelection(child!.objectUuid!)
      session.updateJsonUserDataDraft('{"recovered":true,"part":{"id":7}}', {
        modelId: recovered.modelId, objectUuid: child!.objectUuid!,
        draftRevision: session.store.userDataDraftRevision, sequence: 1,
      })
      expect(await session.applyUserDataDraft()).toBe(true)
      await session.exportSelectedModel()
      expect(downloads).toHaveLength(1)
      expect(downloads[0]!.fileName).toBe('recover-edited.glb')
      const roundTrip = await new GLTFLoader().parseAsync(downloads[0]!.data, '')
      try {
        const triangle = roundTrip.scene.getObjectByName('Triangle')!
        expect(triangle.userData).toMatchObject({ recovered: true, part: { id: 7 } })
      } finally {
        disposeCollectedModelResources(collectModelResources(roundTrip.scene))
      }
    } finally {
      session.dispose()
    }
  })
})
