import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { OptimizationController, type OptimizationPorts } from '@/editor/OptimizationController'
import { OptimizationClient, sha256 } from '@/services/optimization/OptimizationClient'
import type { ImportedModel, ModelId, ModelView, BatchId } from '@/types/editor'
import type { OptimizationResult } from '@/types/optimization'
import { analyzeModel, collectModelResources } from '@/utils/modelStatistics'

async function setup() {
  const root = new THREE.Group()
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
  root.add(mesh)
  const model: ModelView = {
    modelId: 'model' as ModelId, instanceOrdinal: 1, root, animations: [],
    source: { batchId: 'batch' as BatchId, fileName: 'test.glb', virtualPath: 'test.glb', format: 'glb', byteLength: 100 },
    statistics: analyzeModel(root, []).statistics, warnings: [], contentRevision: 1, exportedRevision: 0,
  }
  let selected: ModelView | undefined = model
  let dirty = false
  const bytes = new Uint8Array([1, 2, 3, 4]).buffer
  const statistics = { vertices: 12, triangles: 6, points: 0, lines: 0, materials: 1, textures: 0, textureBytes: 0 }
  const result: OptimizationResult = {
    byteLength: bytes.byteLength, sha256: await sha256(bytes), identity: { 0: root.uuid, 1: mesh.uuid },
    before: statistics, after: statistics, warnings: [],
  }
  const clone = new THREE.Group()
  const geometry = new THREE.BoxGeometry()
  clone.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial()))
  const imported: ImportedModel = { root: clone, animations: [], statistics: model.statistics, source: model.source, warnings: [], resources: collectModelResources(clone) }
  const client = new OptimizationClient()
  vi.spyOn(client, 'capabilities').mockResolvedValue({ protocolVersion: 1, sessionToken: 'token', ktx2Available: true })
  vi.spyOn(client, 'upload').mockResolvedValue({ assetId: 'asset', sourceHash: 'hash' })
  vi.spyOn(client, 'createJob').mockResolvedValue({ jobId: 'job', status: 'completed', stage: 'completed', result })
  vi.spyOn(client, 'result').mockResolvedValue(bytes)
  vi.spyOn(client, 'release').mockResolvedValue()
  const ports: OptimizationPorts = {
    selectedModel: () => selected, isBlocked: () => false, hasDraft: () => dirty,
    prepare: vi.fn().mockResolvedValue(true),
    freeze: vi.fn().mockResolvedValue({ data: bytes, fileName: 'test.glb', exportedRevisions: new Map(), warnings: [], mimeType: 'model/gltf-binary' }),
    parse: vi.fn().mockResolvedValue(imported), preview: vi.fn(), clearPreview: vi.fn(), setView: vi.fn(),
    apply: vi.fn(() => { model.contentRevision++; return true }), download: vi.fn().mockResolvedValue(undefined),
  }
  const controller = new OptimizationController(ports, client)
  controller.syncSelection()
  return { controller, client, ports, model, imported, geometry, bytes, result,
    select: (value: ModelView | undefined) => { selected = value; controller.syncSelection() },
    editDraft: () => { dirty = true; controller.syncSelection() },
  }
}

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('optimization request ownership', () => {
  it('freezes once, previews actual hash-verified bytes, applies once and downloads those exact bytes', async () => {
    const { controller, client, ports, bytes } = await setup()
    await controller.start()
    expect(controller.state.status).toBe('ready')
    expect(ports.parse).toHaveBeenCalledWith(bytes, expect.any(Object), expect.any(AbortSignal))
    controller.apply()
    controller.apply()
    expect(ports.apply).toHaveBeenCalledTimes(1)
    expect(controller.state.applied).toBe(true)
    await controller.download()
    expect(ports.download).toHaveBeenCalledWith(bytes, 'test-optimized.glb')
    expect(client.upload).toHaveBeenCalledTimes(1)
    controller.dispose()
    expect(client.release).toHaveBeenCalledWith('assets', 'asset')
  })

  it('debounces parameter edits while reusing the same baseline', async () => {
    const { controller, client, ports } = await setup()
    await controller.start()
    vi.useFakeTimers()
    controller.updateParameters({ simplifyRatio: 0.6 })
    controller.updateParameters({ simplifyRatio: 0.4 })
    controller.updateParameters({ simplifyRatio: 0.2 })
    await vi.advanceTimersByTimeAsync(400)
    await vi.waitFor(() => expect(controller.state.status).toBe('ready'))
    expect(client.createJob).toHaveBeenCalledTimes(2)
    expect(client.createJob).toHaveBeenLastCalledWith('asset', 1, expect.any(Number), expect.objectContaining({ simplifyRatio: 0.2 }), expect.any(AbortSignal))
    expect(client.upload).toHaveBeenCalledTimes(1)
    expect(ports.freeze).toHaveBeenCalledTimes(1)
    controller.dispose()
  })

  it('rejects metadata edits and clears the preview before an outdated result can be applied', async () => {
    const { controller, ports, editDraft } = await setup()
    await controller.start()
    editDraft()
    expect(controller.state.status).toBe('stale')
    controller.apply()
    await controller.download()
    expect(ports.apply).not.toHaveBeenCalled()
    expect(ports.download).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('disposes a late decoded result after the user changes selected model', async () => {
    const { controller, ports, imported, geometry, select } = await setup()
    let finish!: (model: ImportedModel) => void
    vi.mocked(ports.parse).mockReturnValue(new Promise((resolve) => { finish = resolve }))
    const dispose = vi.spyOn(geometry, 'dispose')
    const pending = controller.start()
    await vi.waitFor(() => expect(ports.parse).toHaveBeenCalled())
    select(undefined)
    finish(imported)
    await pending
    expect(ports.preview).not.toHaveBeenCalled()
    expect(dispose).toHaveBeenCalledOnce()
    expect(controller.state.status).toBe('idle')
    controller.dispose()
  })

  it.each(['hash', 'identity'] as const)('blocks an invalid %s before parsing or applying', async (kind) => {
    const { controller, result, ports } = await setup()
    if (kind === 'hash') result.sha256 = 'invalid'
    else result.identity = { 0: 'unrelated' }
    await controller.start()
    expect(controller.state.status).toBe('error')
    expect(ports.parse).not.toHaveBeenCalled()
    expect(ports.preview).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('blocks unsupported extensions before exporting or uploading', async () => {
    const { controller, model, client, ports } = await setup()
    model.warnings.push({ code: 'UNSUPPORTED_OPTIONAL_GLTF_EXTENSION', message: 'variants' })
    await controller.start()
    expect(controller.state.status).toBe('error')
    expect(ports.freeze).not.toHaveBeenCalled()
    expect(client.upload).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('reclaims an upload accepted by the server after the user cancels', async () => {
    const { controller, client } = await setup()
    let finish!: (value: { assetId: string; sourceHash: string }) => void
    vi.mocked(client.upload).mockReturnValue(new Promise((resolve) => { finish = resolve }))
    const pending = controller.start()
    await vi.waitFor(() => expect(client.upload).toHaveBeenCalled())
    controller.close()
    expect(vi.mocked(client.upload).mock.calls[0]![1].aborted).toBe(false)
    finish({ assetId: 'late-asset', sourceHash: 'hash' })
    await pending
    expect(client.release).toHaveBeenCalledWith('assets', 'late-asset')
    expect(client.createJob).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('cancels a job accepted before the create response arrives', async () => {
    const { controller, client, result, ports } = await setup()
    let finish!: (value: Awaited<ReturnType<OptimizationClient['createJob']>>) => void
    vi.mocked(client.createJob).mockReturnValue(new Promise((resolve) => { finish = resolve }))
    const pending = controller.start()
    await vi.waitFor(() => expect(client.createJob).toHaveBeenCalled())
    controller.close()
    expect(vi.mocked(client.createJob).mock.calls[0]![4].aborted).toBe(false)
    finish({ jobId: 'late-job', status: 'completed', stage: 'completed', result })
    await pending
    expect(client.release).toHaveBeenCalledWith('jobs', 'late-job')
    expect(ports.preview).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('keeps the current result and display after an unsupported display switch', async () => {
    const { controller, ports } = await setup()
    await controller.start()
    vi.mocked(ports.setView).mockImplementation(() => { throw new Error('实例顶点暂不支持') })
    controller.setDisplay('vertices')
    expect(controller.state.display).toBe('material')
    expect(controller.state.status).toBe('ready')
    expect(controller.state.error).toContain('实例顶点')
    controller.dispose()
  })

  it('does not interrupt a transform or export that starts while the result decodes', async () => {
    const { controller, ports, imported, geometry } = await setup()
    const dispose = vi.spyOn(geometry, 'dispose')
    vi.mocked(ports.parse).mockImplementation(async () => {
      ports.isBlocked = () => true
      return imported
    })
    await controller.start()
    expect(controller.state.status).toBe('error')
    expect(controller.state.error).toContain('操作尚未结束')
    expect(ports.preview).not.toHaveBeenCalled()
    expect(dispose).toHaveBeenCalledOnce()
    controller.dispose()
  })
})
