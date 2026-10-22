import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { createResourceBundle } from '@/services/import/ResourceBundle'
import { applyMetadataSidecar } from '@/services/import/metadataSidecar'
import type { BatchId, ResourceBundleId } from '@/types/editor'

function setup(entries: { path: string, text: string, size?: number }[]) {
  const contents = new Map<File, string>()
  const files = entries.map((entry) => {
    const file = new File([entry.text], entry.path.split('/').at(-1)!)
    Object.defineProperty(file, 'webkitRelativePath', { value: entry.path })
    if (entry.size !== undefined) Object.defineProperty(file, 'size', { value: entry.size })
    contents.set(file, entry.text)
    return file
  })
  const readText = vi.fn(async (file: File) => contents.get(file)!)
  const bundle = createResourceBundle({
    bundleId: 'metadata-bundle' as ResourceBundleId,
    batchId: 'metadata-batch' as BatchId,
    files,
    fileReader: { readAsText: readText, readAsArrayBuffer: async () => new ArrayBuffer(0) },
  })
  const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)
  return { bundle, attempt, readText }
}

describe('local userData companion files', () => {
  it('merges business fields without overwriting native source metadata', async () => {
    const { attempt, bundle } = setup([
      { path: 'survey/site.xyz', text: '1 2 3' },
      { path: 'survey/site.xyz.userdata.json', text: '\uFEFF{"assetId":"SITE-42","owner":{"team":"测绘"}}' },
    ])
    const root = new THREE.Points()
    root.userData = { pointCloud: { pointCount: 1 } }
    await applyMetadataSidecar(root, attempt)
    expect(root.userData).toEqual({ pointCloud: { pointCount: 1 }, assetId: 'SITE-42', owner: { team: '测绘' } })
    expect(bundle.listMainFiles()).toHaveLength(1)
    bundle.release()
  })

  it('never binds the same basename from another directory, including literal URL characters', async () => {
    const { attempt, bundle } = setup([
      { path: 'survey/a#%20.xyz', text: '1 2 3' },
      { path: 'other/a#%20.xyz.userdata.json', text: '{"wrong":true}' },
    ])
    const root = new THREE.Group()
    await applyMetadataSidecar(root, attempt)
    expect(root.userData).toEqual({})
    bundle.release()
  })

  it('allows case-insensitive same-directory matches with an explicit warning', async () => {
    const { attempt, bundle } = setup([
      { path: 'scan.xyz', text: '1 2 3' },
      { path: 'SCAN.XYZ.USERDATA.JSON', text: '{"assetId":1}' },
    ])
    const root = new THREE.Group()
    await applyMetadataSidecar(root, attempt)
    expect(root.userData.assetId).toBe(1)
    expect(attempt.listResolutionWarnings()).toMatchObject([{ code: 'DEPENDENCY_CASE_MISMATCH' }])
    bundle.release()
  })

  it.each(['[]', '{', '{"__proto__":{"polluted":true}}', '{"pointCloud":{}}'])('rejects unsafe or conflicting metadata atomically: %s', async (text) => {
    const { attempt, bundle } = setup([
      { path: 'scan.xyz', text: '1 2 3' }, { path: 'scan.xyz.userdata.json', text },
    ])
    const root = new THREE.Group()
    root.userData = { pointCloud: { pointCount: 1 } }
    await expect(applyMetadataSidecar(root, attempt)).rejects.toMatchObject({ name: 'MetadataSidecarError', resourcePath: 'scan.xyz.userdata.json' })
    expect(root.userData).toEqual({ pointCloud: { pointCount: 1 } })
    expect(Object.prototype).not.toHaveProperty('polluted')
    bundle.release()
  })

  it('rejects ambiguous companions and oversized files before reading', async () => {
    const duplicate = setup([
      { path: 'scan.xyz', text: '1 2 3' },
      { path: 'scan.xyz.userdata.json', text: '{}' }, { path: 'scan.xyz.userdata.json', text: '{}' },
    ])
    await expect(duplicate.attempt.readMetadataSidecar!()).rejects.toMatchObject({ code: 'AMBIGUOUS_DEPENDENCY' })
    expect(duplicate.readText).not.toHaveBeenCalled()
    duplicate.bundle.release()
    const large = setup([
      { path: 'scan.xyz', text: '1 2 3' }, { path: 'scan.xyz.userdata.json', text: '{}', size: 1024 * 1024 + 1 },
    ])
    await expect(large.attempt.readMetadataSidecar!()).rejects.toThrow('1 MiB')
    expect(large.readText).not.toHaveBeenCalled()
    large.bundle.release()
  })

  it('does not apply metadata after workspace release or abort while a read is pending', async () => {
    for (const cancel of ['release', 'abort']) {
      const { attempt, bundle, readText } = setup([
        { path: 'scan.xyz', text: '1 2 3' }, { path: 'scan.xyz.userdata.json', text: '{"assetId":1}' },
      ])
      let finish!: (value: string) => void
      readText.mockImplementation(() => new Promise<string>((resolve) => { finish = resolve }))
      const root = new THREE.Group()
      const controller = new AbortController()
      const operation = applyMetadataSidecar(root, attempt, controller.signal)
      if (cancel === 'release') bundle.release()
      else controller.abort()
      finish('{"assetId":1}')
      await expect(operation).rejects.toThrow()
      expect(root.userData).toEqual({})
      bundle.release()
    }
  })
})
