import { describe, expect, it } from 'vitest'
import { inspectGltfExtensions, SUPPORTED_GLTF_EXTENSIONS } from '@/services/import/adapters/gltfCapabilities'
import type { LoadQueueItem } from '@/types/editor'

const item = { queueItemId: 'queue-extensions', mainFile: { normalizedPath: 'owned.glb' } } as LoadQueueItem

describe('glTF capabilities', () => {
  it('recognizes pinned loader extensions including both meshopt protocols', () => {
    const result = inspectGltfExtensions({ extensionsUsed: [...SUPPORTED_GLTF_EXTENSIONS], extensionsRequired: [...SUPPORTED_GLTF_EXTENSIONS] }, item)
    expect(result.warnings).toEqual([])
    expect(result.used.has('EXT_meshopt_compression')).toBe(true)
    expect(result.used.has('KHR_meshopt_compression')).toBe(true)
  })

  it('blocks unknown required extensions with a useful error', () => {
    expect(() => inspectGltfExtensions({ extensionsUsed: ['VENDOR_missing'], extensionsRequired: ['VENDOR_missing'] }, item)).toThrow('VENDOR_missing')
    try {
      inspectGltfExtensions({ extensionsRequired: ['VENDOR_missing'] }, item)
    } catch (error) {
      expect(error).toMatchObject({ code: 'UNSUPPORTED_FORMAT', recoverable: false, resourcePath: 'owned.glb' })
    }
  })

  it('warns about unsupported optional extensions and permits core glTF', () => {
    expect(inspectGltfExtensions({}, item)).toEqual({ used: new Set(), warnings: [] })
    expect(inspectGltfExtensions({ extensionsUsed: ['VENDOR_optional'] }, item).warnings).toEqual([
      expect.objectContaining({ code: 'UNSUPPORTED_OPTIONAL_GLTF_EXTENSION', message: expect.stringContaining('VENDOR_optional') }),
    ])
  })

  it.each([null, [], { extensionsUsed: 'KHR_lights_punctual' }, { extensionsRequired: [1] }, { extensionsRequired: ['KHR_lights_punctual'] }])('rejects malformed declarations %j', (document) => {
    expect(() => inspectGltfExtensions(document, item)).toThrow()
  })
})
