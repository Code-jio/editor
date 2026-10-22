import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { decodeCadModel } from '@/services/import/adapters/cad/CadWorkerClient'
import { buildCadObject } from '@/services/import/adapters/cad/buildCadObject'
import type { CadSceneData, CadWorkerMessage } from '@/services/import/adapters/cad/types'

class FakeWorker {
  onmessage: Worker['onmessage'] = null
  onerror: Worker['onerror'] = null
  onmessageerror: Worker['onmessageerror'] = null
  postMessage = vi.fn()
  terminate = vi.fn()
  message(data: CadWorkerMessage) {
    this.onmessage?.call(this as unknown as Worker, new MessageEvent('message', { data }))
  }
}

function scene(): CadSceneData {
  return {
    root: { name: 'Root', meshes: [0], children: [], userData: {} },
    geometries: [{ positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) }],
    meshes: [{ name: 'Face', geometry: 0, colors: [[1, 0, 0, 1]], userData: { ifc: { expressID: 42 } } }],
    warnings: [],
  }
}

function workerHarness() {
  vi.stubGlobal('location', { href: 'http://localhost/editor/' })
  const worker = new FakeWorker()
  const factory = vi.fn(() => worker as unknown as Worker)
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:cad-test')
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  return { worker, factory, create, revoke }
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

describe('CAD worker lifecycle', () => {
  it('transfers input and terminates/revokes exactly once after success', async () => {
    const { worker, factory, revoke } = workerHarness()
    const cleanups: (() => void)[] = []
    const reportProgress = vi.fn()
    const bytes = new ArrayBuffer(4)
    const promise = decodeCadModel('step', 'model.step', bytes, { workerFactory: factory, reportProgress, registerCleanup: (cleanup) => cleanups.push(cleanup) })
    expect(worker.postMessage).toHaveBeenCalledWith(expect.objectContaining({ format: 'step', bytes, wasmUrl: expect.stringMatching(/^http/) }), [bytes])
    worker.message({ type: 'progress', value: 0.5 })
    const result = scene()
    worker.message({ type: 'result', result })
    await expect(promise).resolves.toBe(result)
    cleanups[0]!()
    expect(reportProgress).toHaveBeenCalledWith(0.5)
    expect(worker.terminate).toHaveBeenCalledTimes(1)
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:cad-test')
    expect(worker.onmessage).toBeNull()
  })

  it('terminates active synchronous decoding when its signal is aborted', async () => {
    const { worker, factory, revoke } = workerHarness()
    const controller = new AbortController()
    const promise = decodeCadModel('ifc', 'model.ifc', new ArrayBuffer(1), { signal: controller.signal, workerFactory: factory })
    controller.abort()
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' })
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(revoke).toHaveBeenCalledOnce()
  })

  it('does not allocate a worker or URL for an already aborted operation', async () => {
    const { factory, create } = workerHarness()
    await expect(decodeCadModel('step', 'model.step', new ArrayBuffer(1), { signal: AbortSignal.abort(), workerFactory: factory })).rejects.toMatchObject({ name: 'AbortError' })
    expect(factory).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('releases resources on parser errors and prevents a late result', async () => {
    const { worker, factory, revoke } = workerHarness()
    const promise = decodeCadModel('igs', 'broken.igs', new ArrayBuffer(1), { workerFactory: factory })
    worker.message({ type: 'error', message: 'Invalid surface' })
    worker.message({ type: 'result', result: scene() })
    await expect(promise).rejects.toThrow('Invalid surface')
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(revoke).toHaveBeenCalledOnce()
  })

  it('revokes the URL even if constructing the worker fails', async () => {
    const { revoke } = workerHarness()
    await expect(decodeCadModel('step', 'model.step', new ArrayBuffer(1), { workerFactory: () => { throw new Error('Worker blocked') } })).rejects.toThrow('Worker blocked')
    expect(revoke).toHaveBeenCalledOnce()
  })

  it('terminates a decoder that never responds', async () => {
    vi.useFakeTimers()
    const { worker, factory, revoke } = workerHarness()
    const promise = decodeCadModel('step', 'model.step', new ArrayBuffer(1), { workerFactory: factory, timeoutMs: 10 })
    const assertion = expect(promise).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(10)
    await assertion
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(revoke).toHaveBeenCalledOnce()
  })

  it('still settles and revokes the URL when termination throws', async () => {
    const { worker, factory, revoke } = workerHarness()
    const cleanupError = new Error('Termination failed')
    worker.terminate.mockImplementation(() => { throw cleanupError })
    const promise = decodeCadModel('step', 'model.step', new ArrayBuffer(1), { workerFactory: factory })
    worker.message({ type: 'result', result: scene() })
    await expect(promise).rejects.toMatchObject({ message: 'CAD worker cleanup failed.', errors: [cleanupError] })
    expect(revoke).toHaveBeenCalledOnce()
  })

  it('retains the primary parser error when both cleanup operations throw', async () => {
    const { worker, factory, revoke } = workerHarness()
    const terminateError = new Error('Termination failed')
    const revokeError = new Error('Revocation failed')
    worker.terminate.mockImplementation(() => { throw terminateError })
    revoke.mockImplementation(() => { throw revokeError })
    const promise = decodeCadModel('step', 'model.step', new ArrayBuffer(1), { workerFactory: factory })
    worker.message({ type: 'error', message: 'Malformed source' })
    await expect(promise).rejects.toMatchObject({ cause: { message: 'Malformed source' }, errors: [expect.objectContaining({ message: 'Malformed source' }), terminateError, revokeError] })
    expect(revoke).toHaveBeenCalledOnce()
  })
})

describe('CAD mesh ownership', () => {
  it('preserves face colors, metadata, and the exact placement matrix', () => {
    const data = scene()
    data.meshes[0]!.colors.push([0, 1, 0, 1])
    data.meshes[0]!.groups = [{ start: 0, count: 3, materialIndex: 1 }]
    const matrix = new THREE.Matrix4().makeTranslation(10, 20, 30).toArray()
    data.meshes[0]!.matrix = matrix
    const root = buildCadObject(data)
    const mesh = root.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial[]>
    expect(mesh.matrix.toArray()).toEqual(matrix)
    expect(mesh.matrixAutoUpdate).toBe(false)
    expect(mesh.userData.ifc.expressID).toBe(42)
    expect(mesh.geometry.groups).toEqual([{ start: 0, count: 3, materialIndex: 1 }])
    expect(mesh.material[1]!.color.getHex()).toBe(0x00ff00)
    mesh.geometry.dispose()
    mesh.material.forEach((material) => material.dispose())
  })

  it('disposes partial geometry/material allocations if later conversion fails', () => {
    const geometryDisposals = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose')
    const materialDisposals = vi.spyOn(THREE.MeshStandardMaterial.prototype, 'dispose')
    const data = scene()
    data.root.meshes.push(99)
    expect(() => buildCadObject(data)).toThrow('missing mesh')
    expect(geometryDisposals).toHaveBeenCalledOnce()
    expect(materialDisposals).toHaveBeenCalledOnce()
  })

  it('continues material cleanup if a geometry dispose listener throws', () => {
    const disposalError = new Error('Geometry listener failed')
    vi.spyOn(THREE.BufferGeometry.prototype, 'dispose').mockImplementation(() => { throw disposalError })
    const materialDisposals = vi.spyOn(THREE.MeshStandardMaterial.prototype, 'dispose')
    const data = scene()
    data.root.meshes.push(99)
    expect(() => buildCadObject(data)).toThrow(AggregateError)
    expect(materialDisposals).toHaveBeenCalledOnce()
  })
})
