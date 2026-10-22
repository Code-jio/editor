import { describe, expect, it, vi } from 'vitest'

import { ModelLoadQueue } from '@/services/import/ModelLoadQueue'
import { toModelImportError } from '@/services/import/importErrors'
import { createResourceBundle } from '@/services/import/ResourceBundle'
import { ResourceBundleRegistry } from '@/services/import/ResourceBundleRegistry'
import type { BatchId, ResourceBundleId } from '@/types/editor'

function file(name: string, virtualPath = name): File {
  const result = new File([name], name)
  Object.defineProperty(result, 'webkitRelativePath', { value: virtualPath })
  return result
}

function bundleHarness() {
  const createObjectURL = vi.fn<(blob: Blob) => string>(() => `blob:test/${crypto.randomUUID()}`)
  const revokeObjectURL = vi.fn()
  const bundle = createResourceBundle({
    batchId: 'batch' as BatchId,
    bundleId: 'bundle' as ResourceBundleId,
    files: [file('first.gltf', 'models/first.gltf'), file('second.gltf')],
    objectUrls: { createObjectURL, revokeObjectURL },
  })
  return { bundle, createObjectURL, revokeObjectURL }
}

describe('dependency supplements', () => {
  it('adds dependencies only to the requested main file, preserving literal names and relative paths', () => {
    const { bundle, createObjectURL, revokeObjectURL } = bundleHarness()
    const [first, second] = bundle.listMainFiles()
    const mesh = file('mesh#1.bin', 'models/mesh#1.bin')
    const texture = file('checker%20image.png', 'textures/checker%20image.png')
    bundle.addDependencies(first!, [mesh])
    bundle.addDependencies(first!, [texture])
    const attempt = bundle.createAttempt(first!)
    attempt.resolve('mesh%231.bin')
    attempt.resolve('../textures/checker%2520image.png')
    expect(createObjectURL.mock.calls.map(([value]) => value)).toEqual([mesh, texture])
    expect(() => bundle.createAttempt(second!).resolve('mesh%231.bin'))
      .toThrow('MISSING_DEPENDENCY')
    expect(() => attempt.resolve('https://example.invalid/mesh%231.bin'))
      .toThrow('REMOTE_DEPENDENCY_BLOCKED')
    expect(bundle.listMainFiles()).toEqual([first, second])
    bundle.release()
    expect(revokeObjectURL).toHaveBeenCalledTimes(2)
    expect(() => bundle.addDependencies(first!, [file('later.bin')]))
      .toThrow(/released/u)
  })

  it('rejects existing, normalized, case-equivalent, and in-selection duplicate paths atomically', () => {
    const { bundle } = bundleHarness()
    const first = bundle.listMainFiles()[0]!
    bundle.addDependencies(first, [file('mesh.bin', 'models/mesh.bin')])
    for (const path of ['models/mesh.bin', 'models/./mesh.bin', 'MODELS/MESH.BIN']) {
      expect(() => bundle.addDependencies(first, [file('new.bin'), file('mesh.bin', path)]))
        .toThrow(/已存在/u)
      expect(() => bundle.createAttempt(first).resolve('new.bin')).toThrow('MISSING_DEPENDENCY')
    }
    expect(() => bundle.addDependencies(first, [file('same.png'), file('same.png')]))
      .toThrow(/已存在/u)
    expect(() => bundle.createAttempt(first).resolve('same.png')).toThrow('MISSING_DEPENDENCY')
    bundle.release()
  })

  it('rejects another main model without adding any files, and preserves ambiguity detection', () => {
    const { bundle } = bundleHarness()
    const first = bundle.listMainFiles()[0]!
    expect(() => bundle.addDependencies(first, [file('new.bin'), file('other.glb')]))
      .toThrow(/主模型/u)
    expect(() => bundle.createAttempt(first).resolve('new.bin')).toThrow('MISSING_DEPENDENCY')
    bundle.addDependencies(first, [file('mesh.bin', 'a/mesh.bin'), file('mesh.bin', 'b/mesh.bin')])
    expect(() => bundle.createAttempt(first).resolve('mesh.bin')).toThrow('AMBIGUOUS_DEPENDENCY')
    bundle.release()
  })

  it('keeps an already created attempt on its original dependency snapshot', () => {
    const { bundle } = bundleHarness()
    const first = bundle.listMainFiles()[0]!
    const oldAttempt = bundle.createAttempt(first)
    bundle.addDependencies(first, [file('mesh.bin')])
    expect(() => oldAttempt.resolve('mesh.bin')).toThrow('MISSING_DEPENDENCY')
    expect(bundle.createAttempt(first).resolve('mesh.bin')).toMatch(/^blob:/u)
    bundle.release()
  })
})

describe('queue dependency recovery', () => {
  it('retries one missing-dependency task, retains earlier supplements, and never repairs other batches implicitly', async () => {
    const registry = new ResourceBundleRegistry()
    const creation = registry.create([file('first.gltf'), file('second.gltf')])
    const foreign = registry.create([file('third.gltf')])
    if (!creation.ok || !foreign.ok) throw new Error('Fixture setup failed')
    const queue = new ModelLoadQueue({
      registry,
      executor: async (item, attempt) => {
        try {
          attempt.resolve('mesh.bin')
          attempt.resolve('texture.png')
        } catch (error) {
          throw toModelImportError(item, error)
        }
      },
    })
    const id = queue.appendBatch(creation.bundle).queuedItemIds[0]!
    queue.appendBatch(foreign.bundle)
    const state = () => queue.getSnapshot().find((item) => item.queueItemId === id)!
    await vi.waitFor(() => expect(queue.getSnapshot().every((item) => item.status === 'failed')).toBe(true))
    queue.retry(id, [])
    expect(state().attempt).toBe(0)
    queue.retry(id, [file('unrelated.png')])
    await vi.waitFor(() => expect(state().status).toBe('failed'))
    expect(state().error?.resourcePath).toBe('mesh.bin')
    queue.retry(id, [file('mesh.bin')])
    await vi.waitFor(() => expect(state().error?.resourcePath).toBe('texture.png'))
    const previous = state()
    expect(() => queue.retry(id, [file('texture.png'), file('mesh.bin')])).toThrow(/已存在/u)
    expect(state()).toEqual(previous)
    queue.retry(id, [file('texture.png')])
    // A duplicate callback while this task is queued/loading must be ignored.
    queue.retry(id, [file('texture.png')])
    await vi.waitFor(() => expect(state().status).toBe('succeeded'))
    expect(state().attempt).toBe(3)
    expect(queue.getSnapshot().filter((item) => item.status === 'failed')).toHaveLength(2)
    queue.dispose()
    expect(registry.listBundleIds()).toEqual([])
  })

  it('ignores a late file-picker response after clear and revokes URLs from an active supplemented attempt', async () => {
    const revokeObjectURL = vi.fn()
    const registry = new ResourceBundleRegistry({
      objectUrls: { createObjectURL: () => 'blob:supplement', revokeObjectURL },
    })
    const creation = registry.create([file('first.gltf')])
    if (!creation.ok) throw new Error('Fixture setup failed')
    let release!: () => void
    const pending = new Promise<void>((resolve) => { release = resolve })
    const queue = new ModelLoadQueue({
      registry,
      executor: async (item, attempt) => {
        try {
          attempt.resolve('mesh.bin')
          await pending
        } catch (error) {
          throw toModelImportError(item, error)
        }
      },
    })
    const id = queue.appendBatch(creation.bundle).queuedItemIds[0]!
    await vi.waitFor(() => expect(queue.getSnapshot()[0]?.status).toBe('failed'))
    queue.retry(id, [file('mesh.bin')])
    await vi.waitFor(() => expect(queue.getSnapshot()[0]?.status).toBe('loading'))
    queue.clearForWorkspaceReset(1)
    queue.retry(id, [file('late.png')])
    release()
    await vi.waitFor(() => expect(registry.listBundleIds()).toEqual([]))
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:supplement')
    expect(queue.getSnapshot().every((item) => item.status === 'cancelled')).toBe(true)
    queue.retry(id, [file('late.png')])
    expect(registry.listBundleIds()).toEqual([])
    queue.dispose()
  })
})
