import { createPinia } from 'pinia'
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { createEditorSession } from '@/editor/createEditorSession'
import type { ModelImportAdapter } from '@/services/import/adapters/ModelImportAdapter'
import type { ResolveImportUnit, SourceUnit } from '@/types/modelUnits'

async function until(predicate: () => boolean): Promise<void> {
  await vi.waitFor(() => expect(predicate()).toBe(true), { timeout: 3000, interval: 5 })
}

function harness(resolveImportUnit: ResolveImportUnit) {
  const roots: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>[] = []
  const geometryDisposals: ReturnType<typeof vi.spyOn>[] = []
  const materialDisposals: ReturnType<typeof vi.spyOn>[] = []
  const adapter: ModelImportAdapter = {
    formats: ['obj', 'fbx'],
    async parse() {
      const root = new THREE.Mesh(new THREE.BoxGeometry(2000, 1000, 500), new THREE.MeshStandardMaterial())
      root.name = 'part'
      root.position.set(3000, 0, 500)
      root.userData = { owner: 'factory' }
      roots.push(root)
      geometryDisposals.push(vi.spyOn(root.geometry, 'dispose'))
      materialDisposals.push(vi.spyOn(root.material, 'dispose'))
      return { root, animations: [], warnings: [] }
    },
  }
  const session = createEditorSession({
    pinia: createPinia(), beforeImportPaint: async () => {},
    importOptions: { adapters: [adapter], resolveImportUnit },
  })
  return { session, roots, geometryDisposals, materialDisposals }
}

describe('model units session ownership', () => {
  it('keeps other model summaries available when one model has unmeasurable bounds', async () => {
    const diagnostic = vi.fn()
    const adapter: ModelImportAdapter = {
      formats: ['glb'],
      async parse({ item }) {
        const root = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial())
        if (item.mainFile.displayName === 'bad.glb') root.position.x = NaN
        return { root, animations: [], warnings: [] }
      },
    }
    const session = createEditorSession({
      pinia: createPinia(), beforeImportPaint: async () => {}, diagnosticReporter: diagnostic,
      importOptions: { adapters: [adapter] },
    })
    try {
      session.appendFiles(['good.glb', 'bad.glb', 'later.glb'].map((name) => new File(['fixture'], name)))
      await until(() => session.store.queuePhase === 'idle')
      expect(session.store.models.map((model) => model.sourceName)).toEqual(['good.glb', 'bad.glb', 'later.glb'])
      expect(session.store.models.map((model) => model.dimensions)).toEqual([[1, 1, 1], null, [1, 1, 1]])
      expect(diagnostic).toHaveBeenCalledOnce()
    } finally { session.dispose() }
  })

  it('reuses measured model dimensions during another imports progress notifications', async () => {
    let root: THREE.Object3D | undefined
    let reportProgress: ((value: number | null) => void) | undefined
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const adapter: ModelImportAdapter = {
      formats: ['glb'],
      async parse(input) {
        if (input.item.mainFile.displayName === 'second.glb') {
          reportProgress = input.reportProgress
          await gate
        }
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial())
        root ??= mesh
        return { root: mesh, animations: [], warnings: [] }
      },
    }
    const session = createEditorSession({
      pinia: createPinia(), beforeImportPaint: async () => {}, importOptions: { adapters: [adapter] },
    })
    try {
      session.appendFiles([new File(['first'], 'first.glb')])
      await until(() => session.store.queuePhase === 'idle')
      const measurement = vi.spyOn(root!, 'updateWorldMatrix')
      session.appendFiles([new File(['second'], 'second.glb')])
      await until(() => reportProgress !== undefined)
      for (let i = 0; i < 50; i++) reportProgress!(i / 50)
      expect(measurement).not.toHaveBeenCalled()
      release()
      await until(() => session.store.models.length === 2)
      expect(session.store.models[0]!.dimensions).toEqual([1, 1, 1])
    } finally { release(); session.dispose() }
  })

  it('publishes metre dimensions and units separately from original business metadata', async () => {
    const resolveUnit = vi.fn<ResolveImportUnit>(async () => 'mm')
    const { session, roots } = harness(resolveUnit)
    try {
      session.appendFiles([
        new File(['fixture'], 'part.obj'),
        new File(['{"units":{"customer":"millimetres"},"tag":42}'], 'part.obj.userdata.json'),
      ])
      await until(() => session.store.models.length === 1)
      expect(resolveUnit).toHaveBeenCalledWith(expect.objectContaining({
        fileName: 'part.obj', dimensions: [2000, 1000, 500], batchId: expect.any(String),
      }), expect.any(AbortSignal))
      expect(session.store.models[0]).toMatchObject({
        units: { sourceUnit: 'mm', metersPerUnit: 0.001, origin: 'user', workspaceUnit: 'm' },
        dimensions: [2, 1, 0.5],
      })
      expect(roots[0]!.getWorldPosition(new THREE.Vector3()).toArray()).toEqual([3, 0, 0.5])
      expect(roots[0]!.userData).toEqual({ owner: 'factory', units: { customer: 'millimetres' }, tag: 42 })
    } finally { session.dispose() }
  })

  it('does not accept a sidecar property as an FBX declared unit', async () => {
    const resolveUnit = vi.fn<ResolveImportUnit>(async () => 'mm')
    const { session, roots } = harness(resolveUnit)
    try {
      session.appendFiles([
        new File(['fixture'], 'part.fbx'),
        new File(['{"unitScaleFactor":100}'], 'part.fbx.userdata.json'),
      ])
      await until(() => session.store.models.length === 1)
      expect(resolveUnit).toHaveBeenCalledOnce()
      expect(session.store.models[0]!.units).toMatchObject({ sourceUnit: 'mm', origin: 'user' })
      expect(roots[0]!.userData.unitScaleFactor).toBe(100)
    } finally { session.dispose() }
  })

  it('skips only the cancelled file, releases its parsed resources and continues the queue', async () => {
    const resolveUnit = vi.fn<ResolveImportUnit>().mockResolvedValueOnce(null).mockResolvedValueOnce('mm')
    const { session, geometryDisposals, materialDisposals } = harness(resolveUnit)
    try {
      session.appendFiles([new File(['one'], 'skip.obj'), new File(['two'], 'keep.obj')])
      await until(() => session.store.queuePhase === 'idle')
      expect(session.store.queueItems.map((item) => item.status)).toEqual(['cancelled', 'succeeded'])
      expect(session.store.models.map((model) => model.sourceName)).toEqual(['keep.obj'])
      expect(geometryDisposals[0]).toHaveBeenCalledOnce()
      expect(materialDisposals[0]).toHaveBeenCalledOnce()
      expect(geometryDisposals[1]).not.toHaveBeenCalled()
      expect(session.store.feedback.filter((item) => item.level === 'error')).toEqual([])
    } finally { session.dispose() }
  })

  it('clears parsed resources while awaiting units and rejects a late selection', async () => {
    let resolve!: (value: SourceUnit | null) => void
    const resolveUnit = vi.fn<ResolveImportUnit>(() => new Promise((settle) => { resolve = settle }))
    const { session, geometryDisposals, materialDisposals } = harness(resolveUnit)
    try {
      session.appendFiles([new File(['fixture'], 'part.obj')])
      await until(() => resolveUnit.mock.calls.length === 1)
      await session.clearWorkspace()
      await until(() => session.store.queuePhase === 'idle')
      expect(geometryDisposals[0]).toHaveBeenCalledOnce()
      expect(materialDisposals[0]).toHaveBeenCalledOnce()
      resolve('mm')
      await Promise.resolve()
      expect(session.store.models).toEqual([])
      expect(session.store.queueItems.every((item) => item.status === 'cancelled')).toBe(true)
    } finally { session.dispose() }
  })
})
