import { describe, expect, it, vi } from 'vitest'

import {
  createResourceBundle,
  type ObjectUrlPort,
  type ResourceFileReader,
  type ResourceResolutionError,
} from '@/services/import/ResourceBundle'
import { ResourceBundleRegistry } from '@/services/import/ResourceBundleRegistry'
import type {
  BatchId,
  ResourceBundleId,
  ResourceFileId,
} from '@/types/editor'
import {
  getVirtualFilePath,
  normalizeVirtualPath,
  resolveVirtualPath,
} from '@/utils/filePaths'

const batchId = 'batch-1' as BatchId
const bundleId = 'bundle-1' as ResourceBundleId

function createFile(
  name: string,
  options: {
    contents?: string
    size?: number
    virtualPath?: string
  } = {},
): File {
  const file = new File([options.contents ?? name], name)

  if (options.virtualPath !== undefined) {
    Object.defineProperty(file, 'webkitRelativePath', {
      configurable: true,
      value: options.virtualPath,
    })
  }
  if (options.size !== undefined) {
    Object.defineProperty(file, 'size', {
      configurable: true,
      value: options.size,
    })
  }

  return file
}

function createHarness(files: readonly File[]) {
  let nextUrl = 0
  const createObjectURL = vi.fn(() => {
    nextUrl += 1
    return `blob:attempt/${nextUrl}`
  })
  const revokeObjectURL = vi.fn(() => undefined)
  const objectUrls: ObjectUrlPort = {
    createObjectURL,
    revokeObjectURL,
  }
  const readAsArrayBuffer = vi.fn(async (file: File) => file.arrayBuffer())
  const readAsText = vi.fn(async (file: File) => file.text())
  const fileReader: ResourceFileReader = {
    readAsArrayBuffer,
    readAsText,
  }
  const bundle = createResourceBundle({
    batchId,
    bundleId,
    files,
    fileReader,
    objectUrls,
  })

  return {
    bundle,
    createObjectURL,
    fileReader,
    objectUrls,
    readAsArrayBuffer,
    readAsText,
    revokeObjectURL,
  }
}

function captureResolutionError(
  resolve: () => string,
): ResourceResolutionError {
  try {
    resolve()
  } catch (error) {
    return error as ResourceResolutionError
  }

  throw new Error('Expected dependency resolution to fail')
}

describe('file paths', () => {
  it('prefers webkitRelativePath and falls back to File.name', () => {
    const nested = createFile('model.gltf', {
      virtualPath: 'drop\\models\\model.gltf',
    })
    const flat = createFile('standalone.glb')

    expect(getVirtualFilePath(nested)).toBe('drop/models/model.gltf')
    expect(getVirtualFilePath(flat)).toBe('standalone.glb')
  })

  it('normalizes slashes, strips query and fragment, and safely decodes percent escapes', () => {
    expect(
      normalizeVirtualPath(
        'drop\\textures\\checker%20image.png?version=1#preview',
      ),
    ).toBe('drop/textures/checker image.png')
    expect(normalizeVirtualPath('drop/bad%2/path%20name.png')).toBe(
      'drop/bad%2/path name.png',
    )
    expect(normalizeVirtualPath('drop/textures%5Cmap.png')).toBe(
      'drop/textures/map.png',
    )
  })

  it('resolves dot segments without escaping the virtual root', () => {
    expect(
      resolveVirtualPath(
        'drop/models/scene/model.gltf',
        '../textures/./map.png',
      ),
    ).toBe('drop/models/textures/map.png')
    expect(
      resolveVirtualPath('drop/model.gltf', '../../../../drop/safe.bin'),
    ).toBe('drop/safe.bin')
  })
})

describe('ResourceBundle dependency resolution', () => {
  it.each([
    ['checker#1.png', 'checker%231.png'],
    ['checker%20image.png', 'checker%2520image.png'],
  ])('preserves literal filename characters in %s', (name, request) => {
    const resource = createFile(name, { virtualPath: `drop/textures/${name}` })
    const { bundle, createObjectURL } = createHarness([
      createFile('model.gltf', { virtualPath: 'drop/model.gltf' }),
      resource,
    ])
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)

    expect(attempt.resolve(`textures/${request}`)).toBe('blob:attempt/1')
    expect(createObjectURL).toHaveBeenCalledWith(resource)
  })

  it('lists supported main files in stable input order', () => {
    const files = [
      createFile('texture.png'),
      createFile('FIRST.GLB'),
      createFile('scene.gltf'),
      createFile('mesh.fbx'),
      createFile('object.obj'),
      createFile('notes.txt'),
    ]
    const { bundle } = createHarness(files)

    expect(
      bundle.listMainFiles().map((descriptor) => [
        descriptor.displayName,
        descriptor.extension,
      ]),
    ).toEqual([
      ['FIRST.GLB', 'glb'],
      ['scene.gltf', 'gltf'],
      ['mesh.fbx', 'fbx'],
      ['object.obj', 'obj'],
    ])
  })

  it('returns stable queue-facing descriptors without retaining File objects', () => {
    const firstFile = createFile('first.glb')
    const secondFile = createFile('second.gltf')
    const { bundle } = createHarness([firstFile, secondFile])

    const firstSnapshot = bundle.listMainFiles()
    const secondSnapshot = bundle.listMainFiles()

    expect(firstSnapshot).toHaveLength(2)
    expect(firstSnapshot[0]).not.toHaveProperty('file')
    expect(firstSnapshot[1]).not.toHaveProperty('file')
    expect(firstSnapshot[0]).toEqual(
      expect.objectContaining({
        resourceFileId: expect.any(String),
        displayName: 'first.glb',
      }),
    )
    expect(firstSnapshot[0]!.resourceFileId).toBe(
      secondSnapshot[0]!.resourceFileId,
    )
    expect(firstSnapshot[0]!.resourceFileId).not.toBe(
      firstSnapshot[1]!.resourceFileId,
    )
  })

  it('snapshots a stateful resource capability exactly once and cannot promote a dependency', () => {
    const mainResourceFileId =
      `${bundleId}:resource-file:0` as ResourceFileId
    const dependencyResourceFileId =
      `${bundleId}:resource-file:1` as ResourceFileId
    const resourceFileIds = [
      mainResourceFileId,
      dependencyResourceFileId,
    ]
    const files = [
      createFile('model.gltf'),
      createFile('mesh.bin'),
    ]
    const fileReader: ResourceFileReader = {
      readAsArrayBuffer: (file) => file.arrayBuffer(),
      readAsText: (file) => file.text(),
    }
    const bundle = createResourceBundle({
      batchId,
      bundleId,
      files,
      fileReader,
      objectUrls: {
        createObjectURL: () => 'blob:attempt/1',
        revokeObjectURL: () => undefined,
      },
      resourceFileIdFactory: () => resourceFileIds.shift()!,
    })
    const mainFile = bundle.listMainFiles()[0]!
    let resourceFileIdReads = 0
    const statefulDescriptor = {
      ...mainFile,
      get resourceFileId() {
        resourceFileIdReads += 1
        return resourceFileIdReads === 1
          ? dependencyResourceFileId
          : mainResourceFileId
      },
    }

    expect(() => bundle.createAttempt(statefulDescriptor)).toThrow(
      /does not belong/i,
    )
    expect(resourceFileIdReads).toBe(1)
  })

  it('rejects a predictable forged resource capability', () => {
    const { bundle } = createHarness([createFile('model.gltf')])
    const mainFile = bundle.listMainFiles()[0]!
    const forgedDescriptor = {
      ...mainFile,
      resourceFileId:
        `${bundle.bundleId}:resource-file:0` as ResourceFileId,
    }

    expect(() => bundle.createAttempt(forgedDescriptor)).toThrow(
      /does not belong/i,
    )
  })

  it('rejects stale descriptors across rebuilt and distinct bundles', () => {
    const fileReader: ResourceFileReader = {
      readAsArrayBuffer: (file) => file.arrayBuffer(),
      readAsText: (file) => file.text(),
    }
    const objectUrls: ObjectUrlPort = {
      createObjectURL: () => 'blob:attempt/1',
      revokeObjectURL: () => undefined,
    }
    const firstBundle = createResourceBundle({
      batchId,
      bundleId,
      files: [createFile('first.gltf')],
      fileReader,
      objectUrls,
    })
    const staleDescriptor = firstBundle.listMainFiles()[0]!

    firstBundle.release()

    const rebuiltBundle = createResourceBundle({
      batchId,
      bundleId,
      files: [createFile('rebuilt.gltf')],
      fileReader,
      objectUrls,
    })
    const distinctBundle = createResourceBundle({
      batchId,
      bundleId: 'bundle-2' as ResourceBundleId,
      files: [createFile('distinct.gltf')],
      fileReader,
      objectUrls,
    })

    expect(() => rebuiltBundle.createAttempt(staleDescriptor)).toThrow(
      /does not belong/i,
    )
    expect(() => distinctBundle.createAttempt(staleDescriptor)).toThrow(
      /does not belong/i,
    )
  })

  it('regenerates colliding resource capabilities within a bundle', () => {
    const collidingId = 'capability-collision' as ResourceFileId
    const uniqueId = 'capability-unique' as ResourceFileId
    const resourceFileIdFactory = vi.fn()
      .mockReturnValueOnce(collidingId)
      .mockReturnValueOnce(collidingId)
      .mockReturnValueOnce(uniqueId)
    const bundle = createResourceBundle({
      batchId,
      bundleId,
      files: [
        createFile('first.glb'),
        createFile('second.gltf'),
      ],
      fileReader: {
        readAsArrayBuffer: (file) => file.arrayBuffer(),
        readAsText: (file) => file.text(),
      },
      objectUrls: {
        createObjectURL: () => 'blob:attempt/1',
        revokeObjectURL: () => undefined,
      },
      resourceFileIdFactory,
    })

    expect(
      bundle.listMainFiles().map((file) => file.resourceFileId),
    ).toEqual([collidingId, uniqueId])
    expect(resourceFileIdFactory).toHaveBeenCalledTimes(3)
  })

  it('reads the main file through the injected reader', async () => {
    const main = createFile('model.gltf', {
      contents: '{"asset":{"version":"2.0"}}',
    })
    const { bundle, readAsArrayBuffer, readAsText } = createHarness([main])
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)

    await expect(attempt.readMainAsText()).resolves.toBe(
      '{"asset":{"version":"2.0"}}',
    )
    await expect(attempt.readMainAsArrayBuffer()).resolves.toBeInstanceOf(
      ArrayBuffer,
    )
    expect(readAsText).toHaveBeenCalledWith(main)
    expect(readAsArrayBuffer).toHaveBeenCalledWith(main)
  })

  it('uses a case-sensitive relative path before basename fallbacks', () => {
    const files = [
      createFile('model.gltf', {
        virtualPath: 'drop/models/model.gltf',
      }),
      createFile('map.png', {
        contents: 'near',
        virtualPath: 'drop/models/textures/map.png',
      }),
      createFile('map.png', {
        contents: 'far',
        virtualPath: 'drop/shared/map.png',
      }),
    ]
    const { bundle, createObjectURL } = createHarness(files)
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)

    expect(attempt.resolve('./textures/map.png')).toBe('blob:attempt/1')
    expect(createObjectURL).toHaveBeenCalledWith(files[1])
    expect(attempt.listResolutionWarnings()).toEqual([])
  })

  it('treats an encoded backslash as a path separator before exact matching', () => {
    const files = [
      createFile('model.gltf', {
        virtualPath: 'drop/models/model.gltf',
      }),
      createFile('map.png', {
        contents: 'near',
        virtualPath: 'drop/models/textures/map.png',
      }),
      createFile('map.png', {
        contents: 'far',
        virtualPath: 'drop/shared/map.png',
      }),
    ]
    const { bundle, createObjectURL } = createHarness(files)
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)

    expect(attempt.resolve('textures%5Cmap.png')).toBe('blob:attempt/1')
    expect(createObjectURL).toHaveBeenCalledWith(files[1])
  })

  it('allows a unique case-insensitive relative match with a warning', () => {
    const files = [
      createFile('model.gltf', {
        virtualPath: 'drop/models/model.gltf',
      }),
      createFile('Map.PNG', {
        virtualPath: 'drop/models/Textures/Map.PNG',
      }),
    ]
    const { bundle } = createHarness(files)
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)

    expect(attempt.resolve('textures/map.png')).toBe('blob:attempt/1')
    expect(attempt.listResolutionWarnings()).toEqual([
      expect.objectContaining({
        code: 'DEPENDENCY_CASE_MISMATCH',
        resourcePath: 'drop/models/Textures/Map.PNG',
      }),
    ])
  })

  it('uses a unique case-sensitive basename fallback', () => {
    const files = [
      createFile('model.obj', {
        virtualPath: 'drop/models/model.obj',
      }),
      createFile('material.mtl', {
        virtualPath: 'drop/materials/material.mtl',
      }),
    ]
    const { bundle, createObjectURL } = createHarness(files)
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)

    expect(attempt.resolve('missing/location/material.mtl')).toBe(
      'blob:attempt/1',
    )
    expect(createObjectURL).toHaveBeenCalledWith(files[1])
    expect(attempt.listResolutionWarnings()).toEqual([])
  })

  it('uses a unique case-insensitive basename fallback with a warning', () => {
    const files = [
      createFile('model.obj', {
        virtualPath: 'drop/models/model.obj',
      }),
      createFile('Material.MTL', {
        virtualPath: 'drop/materials/Material.MTL',
      }),
    ]
    const { bundle } = createHarness(files)
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)

    expect(attempt.resolve('missing/material.mtl')).toBe('blob:attempt/1')
    expect(attempt.listResolutionWarnings()).toEqual([
      expect.objectContaining({
        code: 'DEPENDENCY_CASE_MISMATCH',
        resourcePath: 'drop/materials/Material.MTL',
      }),
    ])
  })

  it('uses prebuilt path indexes without revisiting unrelated files during resolution', () => {
    const files = [
      createFile('model.gltf', {
        virtualPath: 'drop/models/model.gltf',
      }),
      createFile('Target.BIN', {
        virtualPath: 'drop/models/Target.BIN',
      }),
      ...Array.from({ length: 32 }, (_, index) =>
        createFile(`dependency-${index}.bin`, {
          virtualPath: `drop/bulk/dependency-${index}.bin`,
        }),
      ),
    ]
    const { bundle } = createHarness(files)
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)
    const originalLowerCase = String.prototype.toLowerCase
    const originalLocaleLowerCase =
      String.prototype.toLocaleLowerCase
    let unrelatedPathVisits = 0
    const lowerCaseSpy = vi.spyOn(
      String.prototype,
      'toLowerCase',
    ).mockImplementation(function (this: string) {
      const value = String(this)
      if (value.startsWith('drop/bulk/')) {
        unrelatedPathVisits += 1
      }

      return originalLowerCase.call(value)
    })
    const localeLowerCaseSpy = vi.spyOn(
      String.prototype,
      'toLocaleLowerCase',
    ).mockImplementation(function (
      this: string,
      ...args: Parameters<typeof originalLocaleLowerCase>
    ) {
      const value = String(this)
      if (value.startsWith('drop/bulk/')) {
        unrelatedPathVisits += 1
      }

      return originalLocaleLowerCase.apply(value, args)
    })

    try {
      expect(attempt.resolve('target.bin')).toBe('blob:attempt/1')
      expect(unrelatedPathVisits).toBe(0)
    } finally {
      lowerCaseSpy.mockRestore()
      localeLowerCaseSpy.mockRestore()
    }
  })

  it('blocks an ambiguous case-insensitive relative match', () => {
    const files = [
      createFile('model.gltf', {
        virtualPath: 'drop/model.gltf',
      }),
      createFile('map.png', {
        virtualPath: 'drop/Textures/map.png',
      }),
      createFile('MAP.PNG', {
        virtualPath: 'drop/textures/MAP.PNG',
      }),
    ]
    const { bundle } = createHarness(files)
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)
    const error = captureResolutionError(() =>
      attempt.resolve('textures/map.PNG'),
    )

    expect(error).toMatchObject({
      code: 'AMBIGUOUS_DEPENDENCY',
      severity: 'blocking',
      resourcePath: 'textures/map.PNG',
    })
  })

  it('blocks an ambiguous basename fallback', () => {
    const files = [
      createFile('model.gltf', {
        virtualPath: 'drop/model.gltf',
      }),
      createFile('mesh.bin', {
        virtualPath: 'drop/a/mesh.bin',
      }),
      createFile('mesh.bin', {
        virtualPath: 'drop/b/mesh.bin',
      }),
    ]
    const { bundle } = createHarness(files)
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)
    const error = captureResolutionError(() =>
      attempt.resolve('unknown/mesh.bin'),
    )

    expect(error).toMatchObject({
      code: 'AMBIGUOUS_DEPENDENCY',
      severity: 'blocking',
      resourcePath: 'unknown/mesh.bin',
    })
  })

  it('blocks a missing dependency', () => {
    const { bundle } = createHarness([createFile('model.gltf')])
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)
    const error = captureResolutionError(() =>
      attempt.resolve('textures/missing.png'),
    )

    expect(error).toMatchObject({
      code: 'MISSING_DEPENDENCY',
      severity: 'blocking',
      resourcePath: 'textures/missing.png',
    })
  })

  it.each([
    'http://example.test/map.png',
    'HTTPS://example.test/map.png',
    '//example.test/map.png',
  ])('blocks remote dependency %s', (requestUrl) => {
    const { bundle } = createHarness([createFile('model.gltf')])
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)
    const error = captureResolutionError(() => attempt.resolve(requestUrl))

    expect(error).toMatchObject({
      code: 'REMOTE_DEPENDENCY_BLOCKED',
      severity: 'blocking',
      resourcePath: requestUrl,
    })
  })

  it.each([
    'http:example.test/map.png',
    'HTTPS:example.test/map.png',
    'http%3A%2F%2Fexample.test%2Fmap.png',
    '%2F%2Fexample.test%2Fmap.png',
    String.raw`\\example.test\map.png`,
    'http%253A%252F%252Fexample.test%252Fmap.png',
    'blob%253Aexternal%252Fmap.png',
    '%252F%252Fexample.test%252Fmap.png',
    '%255C%255Cexample.test%255Cmap.png',
    '%20%20%2F%2Fexample.test%2Fmap.png',
  ])(
    'blocks normalized remote dependency %s before basename fallback',
    (requestUrl) => {
      const { bundle, createObjectURL } = createHarness([
        createFile('model.gltf'),
        createFile('map.png'),
      ])
      const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)
      const error = captureResolutionError(() => attempt.resolve(requestUrl))

      expect(error).toMatchObject({
        code: 'REMOTE_DEPENDENCY_BLOCKED',
        severity: 'blocking',
        resourcePath: requestUrl,
      })
      expect(createObjectURL).not.toHaveBeenCalled()
    },
  )

  it('does not misclassify a legitimate relative path containing http text', () => {
    const files = [
      createFile('model.gltf'),
      createFile('map.png', {
        virtualPath: 'http-assets/map.png',
      }),
    ]
    const { bundle, createObjectURL } = createHarness(files)
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)

    expect(attempt.resolve('http-assets/map.png')).toBe('blob:attempt/1')
    expect(createObjectURL).toHaveBeenCalledWith(files[1])
  })

  it('passes ordinary data URIs through without creating a Blob URL', () => {
    const { bundle, createObjectURL } = createHarness([
      createFile('model.gltf'),
    ])
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)

    expect(attempt.resolve('data:text/plain,hello%20world')).toBe(
      'data:text/plain,hello%20world',
    )
    expect(attempt.resolve('data:,')).toBe('data:,')
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it.each([
    'data:application/octet-stream;base64,AA==',
    'data:text/plain;base64,SGVsbG8%3D',
    'data:text/plain;base64,SGVs%0AbG8=',
    'data:text/plain;base64,SGVs bG8=',
    'data:text/plain;base64,SGVsbG8',
    'data:application/octet-stream;base64,AQ',
    'data:application/octet-stream;base64,AB==',
    'data:;BASE64,',
  ])('passes a valid base64 data URI %s unchanged', (requestUrl) => {
    const { bundle, createObjectURL } = createHarness([
      createFile('model.gltf'),
    ])
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)

    expect(attempt.resolve(requestUrl)).toBe(requestUrl)
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it.each([
    'data:not-a-data-uri',
    'data:text/plain;base64',
    'data:text/plain;base64,%%%',
    'data:text/plain;base64,SGVsbG8===',
    'data:text/plain;base64,AA=',
    'data:text/plain;base64,A',
    'data:text/plain;base64,AA*=',
    'data:text/plain;base64,SGVsbG8%ZZ',
  ])(
    'blocks an invalid data URI %s before local fallback',
    (requestUrl) => {
      const { bundle, createObjectURL } = createHarness([
        createFile('model.gltf'),
        createFile(requestUrl),
      ])
      const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)
      const error = captureResolutionError(() => attempt.resolve(requestUrl))

      expect(error).toMatchObject({
        code: 'REMOTE_DEPENDENCY_BLOCKED',
        severity: 'blocking',
        resourcePath: requestUrl,
      })
      expect(createObjectURL).not.toHaveBeenCalled()
    },
  )

  it('accepts only blob URLs created by the current attempt', () => {
    const files = [
      createFile('model.gltf'),
      createFile('mesh.bin'),
    ]
    const { bundle } = createHarness(files)
    const firstAttempt = bundle.createAttempt(bundle.listMainFiles()[0]!)
    const secondAttempt = bundle.createAttempt(bundle.listMainFiles()[0]!)
    const ownedUrl = firstAttempt.resolve('mesh.bin')

    expect(firstAttempt.resolve(ownedUrl)).toBe(ownedUrl)
    expect(
      captureResolutionError(() =>
        secondAttempt.resolve(ownedUrl),
      ),
    ).toMatchObject({
      code: 'REMOTE_DEPENDENCY_BLOCKED',
      severity: 'blocking',
      resourcePath: ownedUrl,
    })
    expect(
      captureResolutionError(() =>
        firstAttempt.resolve('blob:external/resource'),
      ),
    ).toMatchObject({
      code: 'REMOTE_DEPENDENCY_BLOCKED',
      severity: 'blocking',
      resourcePath: 'blob:external/resource',
    })
  })

  it('revokes every created URL exactly once when an attempt is disposed', () => {
    const files = [
      createFile('model.gltf'),
      createFile('mesh.bin'),
      createFile('map.png'),
    ]
    const { bundle, createObjectURL, revokeObjectURL } = createHarness(files)
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)

    const meshUrl = attempt.resolve('mesh.bin')
    const mapUrl = attempt.resolve('map.png')
    expect(attempt.resolve('mesh.bin')).toBe(meshUrl)

    attempt.dispose()
    attempt.dispose()

    expect(createObjectURL).toHaveBeenCalledTimes(2)
    expect(revokeObjectURL).toHaveBeenCalledTimes(2)
    expect(revokeObjectURL).toHaveBeenCalledWith(meshUrl)
    expect(revokeObjectURL).toHaveBeenCalledWith(mapUrl)
  })

  it('disposes active attempts when the bundle is released', () => {
    const files = [
      createFile('model.gltf'),
      createFile('mesh.bin'),
    ]
    const { bundle, revokeObjectURL } = createHarness(files)
    const mainFile = bundle.listMainFiles()[0]!
    const attempt = bundle.createAttempt(mainFile)
    const ownedUrl = attempt.resolve('mesh.bin')

    bundle.release()
    bundle.release()

    expect(revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).toHaveBeenCalledWith(ownedUrl)
    expect(() => attempt.readMainAsText()).toThrow(/disposed/i)
    expect(() => bundle.createAttempt(mainFile)).toThrow(/released/i)
  })

  it('uses trusted cleanup when public attempt disposal is overwritten', () => {
    const files = [
      createFile('model.gltf'),
      createFile('mesh.bin'),
    ]
    const { bundle, revokeObjectURL } = createHarness(files)
    const mainFile = bundle.listMainFiles()[0]!
    const probeAttempt = bundle.createAttempt(mainFile)
    const attemptPrototype = Object.getPrototypeOf(
      probeAttempt,
    ) as {
      dispose(): void
    }
    probeAttempt.dispose()
    const publicFailure = new Error(
      'public attempt cleanup was overwritten',
    )
    const prototypeDispose = vi
      .spyOn(attemptPrototype, 'dispose')
      .mockImplementation(() => {
        throw publicFailure
      })
    const firstAttempt = bundle.createAttempt(mainFile)
    const secondAttempt = bundle.createAttempt(mainFile)
    const firstUrl = firstAttempt.resolve('mesh.bin')
    const secondUrl = secondAttempt.resolve('mesh.bin')
    const instanceDispose = vi.fn(() => {
        throw publicFailure
    })
    Object.defineProperty(firstAttempt, 'dispose', {
      configurable: true,
      value: instanceDispose,
    })

    try {
      expect(() => bundle.release()).not.toThrow()
      expect(instanceDispose).not.toHaveBeenCalled()
      expect(prototypeDispose).not.toHaveBeenCalled()
      expect(revokeObjectURL).toHaveBeenCalledTimes(2)
      expect(revokeObjectURL).toHaveBeenCalledWith(firstUrl)
      expect(revokeObjectURL).toHaveBeenCalledWith(secondUrl)
      expect(bundle.listMainFiles()).toEqual([])
      expect(() => bundle.createAttempt(mainFile)).toThrow(/released/i)
      expect(() => firstAttempt.readMainAsText()).toThrow(/disposed/i)
      expect(() => secondAttempt.readMainAsText()).toThrow(/disposed/i)

      expect(() => bundle.release()).not.toThrow()
      expect(revokeObjectURL).toHaveBeenCalledTimes(2)
    } finally {
      prototypeDispose.mockRestore()
    }
  })

  it('keeps only failed trusted cleanup capabilities for release retry', () => {
    const files = [
      createFile('model.gltf'),
      createFile('mesh.bin'),
    ]
    const trustedFailure = new Error('trusted cleanup failed')
    const { bundle, revokeObjectURL } = createHarness(files)
    const mainFile = bundle.listMainFiles()[0]!
    const firstAttempt = bundle.createAttempt(mainFile)
    const secondAttempt = bundle.createAttempt(mainFile)
    const firstUrl = firstAttempt.resolve('mesh.bin')
    const secondUrl = secondAttempt.resolve('mesh.bin')
    const originalMapDelete = Map.prototype.delete
    const originalSetDelete = Set.prototype.delete
    let failFirstCleanup = true
    const shouldFailCleanup = (key: unknown) => {
      if (key !== firstAttempt || !failFirstCleanup) {
        return false
      }
      failFirstCleanup = false
      return true
    }
    const mapDelete = vi
      .spyOn(Map.prototype, 'delete')
      .mockImplementation(function (
        this: Map<unknown, unknown>,
        key: unknown,
      ) {
        if (shouldFailCleanup(key)) {
          throw trustedFailure
        }
        return originalMapDelete.call(this, key)
      })
    const setDelete = vi
      .spyOn(Set.prototype, 'delete')
      .mockImplementation(function (
        this: Set<unknown>,
        key: unknown,
      ) {
        if (shouldFailCleanup(key)) {
          throw trustedFailure
        }
        return originalSetDelete.call(this, key)
      })
    const countFirstCleanupDeletes = () =>
      mapDelete.mock.calls.filter(([key]) => key === firstAttempt)
        .length +
      setDelete.mock.calls.filter(([key]) => key === firstAttempt)
        .length

    try {
      let releaseError: unknown
      try {
        bundle.release()
      } catch (error) {
        releaseError = error
      }

      expect(releaseError).toBeInstanceOf(AggregateError)
      expect((releaseError as AggregateError).errors).toEqual([
        trustedFailure,
      ])
      expect(revokeObjectURL).toHaveBeenCalledTimes(2)
      expect(revokeObjectURL).toHaveBeenCalledWith(firstUrl)
      expect(revokeObjectURL).toHaveBeenCalledWith(secondUrl)
      expect(bundle.listMainFiles()).toEqual([mainFile])
      expect(() => bundle.createAttempt(mainFile)).toThrow(/releas/i)
      expect(() => firstAttempt.readMainAsText()).toThrow(/disposed/i)
      expect(() => secondAttempt.readMainAsText()).toThrow(/disposed/i)
      expect(countFirstCleanupDeletes()).toBe(1)

      expect(() => bundle.release()).not.toThrow()
      expect(countFirstCleanupDeletes()).toBe(2)
      expect(revokeObjectURL).toHaveBeenCalledTimes(2)
      expect(bundle.listMainFiles()).toEqual([])

      expect(() => bundle.release()).not.toThrow()
      expect(countFirstCleanupDeletes()).toBe(2)
      expect(revokeObjectURL).toHaveBeenCalledTimes(2)
    } finally {
      mapDelete.mockRestore()
      setDelete.mockRestore()
    }
  })

  it('does not let a released bundle use an old queue-facing descriptor to read a File', () => {
    const { bundle, readAsText } = createHarness([
      createFile('model.gltf', {
        contents: '{"asset":{"version":"2.0"}}',
      }),
    ])
    const mainFile = bundle.listMainFiles()[0]!

    bundle.release()

    expect(() => bundle.createAttempt(mainFile)).toThrow(/released/i)
    expect(readAsText).not.toHaveBeenCalled()
  })
})

describe('ResourceBundleRegistry', () => {
  function createRegistry() {
    let nextBundle = 0
    let nextBatch = 0
    const createObjectURL = vi.fn(() => 'blob:registry/1')
    const revokeObjectURL = vi.fn()
    const registry = new ResourceBundleRegistry({
      batchIdFactory: () => {
        nextBatch += 1
        return `batch-${nextBatch}` as BatchId
      },
      bundleIdFactory: () => {
        nextBundle += 1
        return `bundle-${nextBundle}` as ResourceBundleId
      },
      fileReader: {
        readAsArrayBuffer: (file) => file.arrayBuffer(),
        readAsText: (file) => file.text(),
      },
      objectUrls: {
        createObjectURL,
        revokeObjectURL,
      },
    })

    return {
      createObjectURL,
      registry,
      revokeObjectURL,
    }
  }

  it('does not register a dependency-only or unsupported batch', () => {
    const { registry } = createRegistry()
    const result = registry.create([
      createFile('mesh.bin'),
      createFile('texture.png'),
      createFile('readme.txt'),
    ])

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'NO_SUPPORTED_MAIN_FILE',
        severity: 'blocking',
      },
    })
    expect(registry.listBundleIds()).toEqual([])
  })

  it('warns at the inclusive 100 MB batch boundary without blocking import', () => {
    const { registry } = createRegistry()
    const result = registry.create([
      createFile('model.glb', {
        size: 100 * 1024 * 1024,
      }),
    ])

    expect(result).toMatchObject({
      ok: true,
      warnings: [
        expect.objectContaining({
          code: 'LARGE_BATCH',
        }),
      ],
    })
    if (!result.ok) {
      throw new Error('Expected a supported bundle')
    }
    expect(result.bundle.listMainFiles()).toHaveLength(1)
  })

  it('does not warn below the 100 MB batch boundary', () => {
    const { registry } = createRegistry()
    const result = registry.create([
      createFile('model.glb', {
        size: 100 * 1024 * 1024 - 1,
      }),
    ])

    expect(result).toMatchObject({
      ok: true,
      warnings: [],
    })
  })

  it('queries bundles by ID and releases only after the final retryable reference ends', () => {
    const { registry } = createRegistry()
    const result = registry.create([
      createFile('first.glb'),
      createFile('second.gltf'),
    ])
    if (!result.ok) {
      throw new Error('Expected a supported bundle')
    }
    const { bundle } = result

    expect(registry.get(bundle.bundleId)).toBe(bundle)
    registry.retain(bundle.bundleId, 'queue-1')
    registry.retain(bundle.bundleId, 'queue-2')
    registry.releaseReference(bundle.bundleId, 'queue-1')
    expect(registry.get(bundle.bundleId)).toBe(bundle)

    registry.releaseReference(bundle.bundleId, 'queue-2', {
      retryable: true,
    })
    expect(registry.get(bundle.bundleId)).toBe(bundle)

    registry.retain(bundle.bundleId, 'queue-2')
    registry.releaseReference(bundle.bundleId, 'queue-2')
    expect(registry.get(bundle.bundleId)).toBeUndefined()
  })

  it('revokes attempt URLs and disables readers through final reference release', () => {
    const { createObjectURL, registry, revokeObjectURL } = createRegistry()
    const result = registry.create([
      createFile('model.gltf'),
      createFile('mesh.bin'),
    ])
    if (!result.ok) {
      throw new Error('Expected a supported bundle')
    }
    const { bundle } = result
    registry.retain(bundle.bundleId, 'queue-1')
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)
    const objectUrl = attempt.resolve('mesh.bin')

    registry.releaseReference(bundle.bundleId, 'queue-1')
    registry.releaseReference(bundle.bundleId, 'queue-1')

    expect(registry.get(bundle.bundleId)).toBeUndefined()
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).toHaveBeenCalledWith(objectUrl)
    expect(() => attempt.readMainAsText()).toThrow(/disposed/i)
    expect(() => attempt.resolve('mesh.bin')).toThrow(/disposed/i)
  })

  it('uses trusted attempt cleanup through final reference release', () => {
    const { registry, revokeObjectURL } = createRegistry()
    const result = registry.create([
      createFile('model.gltf'),
      createFile('mesh.bin'),
    ])
    if (!result.ok) {
      throw new Error('Expected a supported bundle')
    }
    const { bundle } = result
    registry.retain(bundle.bundleId, 'queue-1')
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)
    const objectUrl = attempt.resolve('mesh.bin')
    const publicDispose = vi
      .spyOn(attempt, 'dispose')
      .mockImplementation(() => {
        throw new Error('public attempt cleanup was overwritten')
      })

    expect(() => {
      registry.releaseReference(bundle.bundleId, 'queue-1')
    }).not.toThrow()
    expect(publicDispose).not.toHaveBeenCalled()
    expect(registry.get(bundle.bundleId)).toBeUndefined()
    expect(registry.getByBatchId(bundle.batchId)).toBeUndefined()
    expect(revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).toHaveBeenCalledWith(objectUrl)
    expect(() => attempt.readMainAsText()).toThrow(/disposed/i)

    registry.releaseReference(bundle.bundleId, 'queue-1')
    expect(revokeObjectURL).toHaveBeenCalledTimes(1)
  })

  it('makes retain and release transitions idempotent', () => {
    const { registry } = createRegistry()
    const result = registry.create([createFile('model.glb')])
    if (!result.ok) {
      throw new Error('Expected a supported bundle')
    }
    const { bundle } = result

    registry.retain(bundle.bundleId, 'queue-1')
    registry.retain(bundle.bundleId, 'queue-1')
    registry.releaseReference(bundle.bundleId, 'queue-1')
    registry.releaseReference(bundle.bundleId, 'queue-1')

    expect(registry.get(bundle.bundleId)).toBeUndefined()
  })

  it('keeps the final reference retryable until bundle release commits', () => {
    const { registry, revokeObjectURL } = createRegistry()
    const result = registry.create([
      createFile('model.gltf'),
      createFile('mesh.bin'),
    ])
    if (!result.ok) {
      throw new Error('Expected a supported bundle')
    }
    const { bundle } = result
    const attempt = bundle.createAttempt(bundle.listMainFiles()[0]!)
    attempt.resolve('mesh.bin')
    registry.retain(bundle.bundleId, 'queue-1')
    const originalRelease = bundle.release.bind(bundle)
    const releaseFailure = new Error('release failed after cleanup')
    let releaseCalls = 0
    const release = vi.spyOn(bundle, 'release').mockImplementation(() => {
      releaseCalls += 1
      originalRelease()
      if (releaseCalls === 1) {
        throw releaseFailure
      }
    })

    expect(() => {
      registry.releaseReference(bundle.bundleId, 'queue-1')
    }).toThrow(releaseFailure)
    expect(registry.get(bundle.bundleId)).toBe(bundle)
    expect(registry.getByBatchId(bundle.batchId)).toBe(bundle)

    expect(() => {
      registry.releaseReference(bundle.bundleId, 'queue-1')
    }).not.toThrow()
    expect(registry.get(bundle.bundleId)).toBeUndefined()
    expect(registry.getByBatchId(bundle.batchId)).toBeUndefined()
    expect(release).toHaveBeenCalledTimes(2)
    expect(revokeObjectURL).toHaveBeenCalledTimes(1)
  })

  it('commits final release when a real attempt catches URL revoke failure', () => {
    const { registry, revokeObjectURL } = createRegistry()
    const result = registry.create([
      createFile('model.gltf'),
      createFile('mesh.bin'),
    ])
    if (!result.ok) {
      throw new Error('Expected a supported bundle')
    }
    const { bundle } = result
    const mainFile = bundle.listMainFiles()[0]!
    const firstAttempt = bundle.createAttempt(mainFile)
    const secondAttempt = bundle.createAttempt(mainFile)
    firstAttempt.resolve('mesh.bin')
    secondAttempt.resolve('mesh.bin')
    registry.retain(bundle.bundleId, 'queue-1')
    revokeObjectURL.mockImplementationOnce(() => {
      throw new Error('first browser revoke failed')
    })

    expect(() => {
      registry.releaseReference(bundle.bundleId, 'queue-1')
    }).not.toThrow()
    expect(registry.get(bundle.bundleId)).toBeUndefined()
    expect(() => firstAttempt.readMainAsText()).toThrow(/disposed/i)
    expect(() => secondAttempt.readMainAsText()).toThrow(/disposed/i)

    registry.releaseReference(bundle.bundleId, 'queue-1')
    expect(revokeObjectURL).toHaveBeenCalledTimes(2)
  })

  it('disposes every entry best-effort and keeps failed ownership retryable', () => {
    const { registry } = createRegistry()
    const firstResult = registry.create([createFile('first.glb')])
    const secondResult = registry.create([createFile('second.glb')])
    const thirdResult = registry.create([createFile('third.glb')])
    if (!firstResult.ok || !secondResult.ok || !thirdResult.ok) {
      throw new Error('Expected supported bundles')
    }
    const firstFailure = new Error('first release failed')
    const secondFailure = new Error('second release failed')
    let firstMayFail = true
    let secondMayFail = true
    const firstRelease = vi
      .spyOn(firstResult.bundle, 'release')
      .mockImplementation(() => {
        if (firstMayFail) {
          throw firstFailure
        }
      })
    const secondRelease = vi
      .spyOn(secondResult.bundle, 'release')
      .mockImplementation(() => {
        if (secondMayFail) {
          throw secondFailure
        }
      })
    const thirdRelease = vi.spyOn(thirdResult.bundle, 'release')

    let disposalError: unknown
    try {
      registry.dispose()
    } catch (error) {
      disposalError = error
    }

    expect(disposalError).toBeInstanceOf(AggregateError)
    expect((disposalError as AggregateError).errors).toEqual([
      firstFailure,
      secondFailure,
    ])
    expect(registry.get(firstResult.bundleId)).toBe(firstResult.bundle)
    expect(registry.get(secondResult.bundleId)).toBe(secondResult.bundle)
    expect(registry.get(thirdResult.bundleId)).toBeUndefined()
    expect(thirdRelease).toHaveBeenCalledTimes(1)

    firstMayFail = false
    secondMayFail = false
    expect(() => registry.dispose()).not.toThrow()
    expect(registry.listBundleIds()).toEqual([])
    expect(firstRelease).toHaveBeenCalledTimes(2)
    expect(secondRelease).toHaveBeenCalledTimes(2)
    expect(thirdRelease).toHaveBeenCalledTimes(1)
  })
})
