import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

import { UserDataValidationError } from '@/types/errors'
import type {
  BatchAppendResult,
  BatchId,
  CollectedModelResources,
  DraftConfirmationContext,
  EditorWarning,
  EngineEvent,
  ExportArtifact,
  ExportScope,
  FeedbackMessage,
  FileDescriptorDto,
  ImportedModel,
  LoadQueueItem,
  LoadQueueItemDto,
  ModelId,
  ModelSource,
  ModelStatistics,
  ModelSummaryDto,
  ObjectUuid,
  OperationToken,
  QueueEvent,
  QueueItemId,
  ResourceBundleId,
  ResourceFileId,
  SceneTreeNodeDto,
  SelectedObjectDto,
  UserDataUpdateResult,
} from '@/types/editor'
import type {
  EditorError,
  EditorErrorCode,
  UserDataValidationCode,
  UserDataValidationIssue,
} from '@/types/errors'
import type { JsonArray, JsonObject } from '@/types/json'
import type { ConfirmationGateway, DownloadPort } from '@/types/ports'
import * as userDataCodecModule from '@/utils/userDataCodec'

const { userDataCodec } = userDataCodecModule

interface JSDOMInstance {
  readonly window: {
    readonly document: {
      querySelector(selector: string): object | null
    }
  }
}

const runtimeRequire = createRequire(import.meta.url)
const { JSDOM } = runtimeRequire('jsdom') as {
  readonly JSDOM: new (html?: string) => JSDOMInstance
}
const { Object3D } = runtimeRequire('three') as {
  readonly Object3D: new () => object
}

function createNestedObject(depth: number): Record<string, unknown> {
  const root: Record<string, unknown> = {}
  let cursor = root
  for (let level = 0; level < depth; level += 1) {
    const child: Record<string, unknown> = {}
    cursor.child = child
    cursor = child
  }
  return root
}

type StatefulProxyMutation = 'dangerous-key' | 'non-finite' | 'self-cycle'

function createStatefulProxy(mutation: StatefulProxyMutation): {
  input: Record<string, unknown>
  ownKeysCalls: () => number
} {
  const target = { safe: 1 }
  let ownKeysCallCount = 0

  const input = new Proxy<Record<string, unknown>>(target, {
    ownKeys() {
      ownKeysCallCount += 1
      return mutation === 'dangerous-key' && ownKeysCallCount >= 3
        ? ['safe', '__proto__']
        : ['safe']
    },
    getOwnPropertyDescriptor(_target, property) {
      if (property === '__proto__') {
        return {
          configurable: true,
          enumerable: true,
          value: { polluted: true },
          writable: true,
        }
      }

      let value: unknown = 1
      if (ownKeysCallCount >= 3 && mutation === 'non-finite') {
        value = Number.NaN
      }
      if (ownKeysCallCount >= 3 && mutation === 'self-cycle') {
        value = input
      }
      return {
        configurable: true,
        enumerable: true,
        value,
        writable: true,
      }
    },
  })

  return {
    input,
    ownKeysCalls: () => ownKeysCallCount,
  }
}

describe('userDataCodec', () => {
  it('normalizes supported JSON data into an independent plain object', () => {
    const input = {
      title: 'sample',
      enabled: true,
      count: 3,
      empty: null,
      nested: {
        tags: ['a', 2, false, null, { z: 1 }],
      },
    }

    const normalized = userDataCodec.normalize(input)
    const normalizedNested = normalized.nested as JsonObject
    const normalizedTags = normalizedNested.tags as JsonArray

    expect(normalized).toEqual(input)
    expect(normalized).not.toBe(input)
    expect(normalizedNested).not.toBe(input.nested)
    expect(normalizedTags).not.toBe(input.nested.tags)

    input.nested.tags[0] = 'changed'
    expect(normalizedTags[0]).toBe('a')
  })

  it('rejects non-object roots with a JSONPath error', () => {
    for (const input of [null, [], 'value', 1, true]) {
      expect(() => userDataCodec.normalize(input)).toThrowError(
        expect.objectContaining({
          name: 'UserDataValidationError',
          path: '$',
        }),
      )
    }
  })

  it.each([
    ['undefined', undefined],
    ['function', () => undefined],
    ['symbol', Symbol('invalid')],
    ['bigint', 1n],
    ['Date', new Date('2026-01-01T00:00:00.000Z')],
    ['Map', new Map([['key', 'value']])],
    ['Set', new Set(['value'])],
    ['Three.js Object3D', new Object3D()],
  ])('rejects a nested %s and reports its JSONPath', (_label, value) => {
    expect(() =>
      userDataCodec.normalize({
        safe: {
          invalid: value,
        },
      }),
    ).toThrowError(
      expect.objectContaining({
        name: 'UserDataValidationError',
        path: '$.safe.invalid',
      }),
    )
  })

  it('rejects DOM instances created by JSDOM', () => {
    const dom = new JSDOM('<main id="target"></main>')
    const target = dom.window.document.querySelector('#target')

    expect(() => userDataCodec.normalize({ target })).toThrowError(
      expect.objectContaining({
        name: 'UserDataValidationError',
        path: '$.target',
      }),
    )
  })

  it.each([
    ['NaN', Number.NaN],
    ['positive infinity', Number.POSITIVE_INFINITY],
    ['negative infinity', Number.NEGATIVE_INFINITY],
  ])('rejects %s numbers', (_label, value) => {
    expect(() => userDataCodec.normalize({ measurements: [value] })).toThrowError(
      expect.objectContaining({
        name: 'UserDataValidationError',
        path: '$.measurements[0]',
      }),
    )
  })

  it('rejects sparse arrays at the missing index', () => {
    const sparse = new Array<string>(3)
    sparse[0] = 'first'
    sparse[2] = 'third'

    expect(() => userDataCodec.normalize({ sparse })).toThrowError(
      expect.objectContaining({
        name: 'UserDataValidationError',
        path: '$.sparse[1]',
      }),
    )
  })

  it('rejects arrays with a forged prototype without invoking inherited getters', () => {
    const hostilePrototype = Object.create(Array.prototype) as object
    Object.defineProperties(hostilePrototype, {
      constructor: {
        get() {
          throw new Error('constructor getter must not run')
        },
      },
      toJSON: {
        get() {
          throw new Error('toJSON getter must not run')
        },
      },
    })
    const hostileArray = [Number.POSITIVE_INFINITY]
    Object.setPrototypeOf(hostileArray, hostilePrototype)

    expect(Array.isArray(hostileArray)).toBe(true)
    expect(() => userDataCodec.validate({ hostileArray })).not.toThrow()
    expect(userDataCodec.validate({ hostileArray })).toEqual([
      expect.objectContaining({
        code: 'NON_PLAIN_OBJECT',
        severity: 'error',
        path: '$.hostileArray',
      }),
    ])
    expect(() => userDataCodec.normalize({ hostileArray })).toThrow(
      UserDataValidationError,
    )
  })

  it('returns a blocking issue before traversing excessively deep input', () => {
    const root = createNestedObject(20_000)

    expect(() => userDataCodec.validate(root)).not.toThrow()
    expect(userDataCodec.validate(root)).toEqual([
      expect.objectContaining({
        code: 'UNSUPPORTED_TYPE',
        severity: 'error',
        message: expect.stringContaining('depth'),
      }),
    ])
    expect(userDataCodecModule).toHaveProperty('MAX_USER_DATA_DEPTH', 256)
    expect(() => userDataCodec.normalize(root)).toThrow(
      UserDataValidationError,
    )
  })

  it('accepts depth 256 and blocks depth 257', () => {
    const accepted = createNestedObject(256)
    const blocked = createNestedObject(257)

    expect(userDataCodec.validate(accepted)).toEqual([])
    expect(() => userDataCodec.normalize(accepted)).not.toThrow()
    expect(userDataCodec.validate(blocked)).toEqual([
      expect.objectContaining({
        code: 'UNSUPPORTED_TYPE',
        severity: 'error',
      }),
    ])
  })

  it('rejects cyclic references and reports the repeated path', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic

    expect(() => userDataCodec.normalize({ cyclic })).toThrowError(
      expect.objectContaining({
        name: 'UserDataValidationError',
        path: '$.cyclic.self',
      }),
    )
  })

  it('rejects an own __proto__ property', () => {
    const parsed = JSON.parse('{"__proto__":{"polluted":true}}') as Record<
      string,
      unknown
    >

    expect(() => userDataCodec.normalize(parsed)).toThrowError(
      expect.objectContaining({
        name: 'UserDataValidationError',
        path: '$["__proto__"]',
      }),
    )
  })

  it('accepts null-prototype objects and normalizes them to JSON objects', () => {
    const nullPrototype = Object.assign(
      Object.create(null) as Record<string, unknown>,
      {
        value: 'valid',
        nested: Object.assign(Object.create(null) as Record<string, unknown>, {
          enabled: true,
        }),
      },
    )

    const normalized = userDataCodec.normalize(nullPrototype)

    expect(normalized).toEqual({
      value: 'valid',
      nested: { enabled: true },
    })
    expect(Object.getPrototypeOf(normalized)).toBe(Object.prototype)
    expect(Object.getPrototypeOf(normalized.nested as object)).toBe(
      Object.prototype,
    )
  })

  it('rejects class instances', () => {
    class CustomValue {
      value = 'invalid'
    }

    expect(() => userDataCodec.normalize({ custom: new CustomValue() })).toThrow(
      UserDataValidationError,
    )
  })

  it('returns the approved non-blocking warning for gltfExtensions', () => {
    const input = {
      gltfExtensions: {
        EXT_mesh_gpu_instancing: {
          attributes: {
            TRANSLATION: 0,
          },
        },
      },
    }

    const issues = userDataCodec.validate(input)
    const normalized = userDataCodec.normalize(input)

    expect(normalized).toEqual(input)
    expect(issues).toEqual([
      {
        code: 'GLTF_EXTENSIONS_PRESENT',
        severity: 'warning',
        path: '$.gltfExtensions',
        message: expect.any(String),
      },
    ])
  })

  it('collects multiple blocking validation issues without throwing', () => {
    const sparse = new Array<unknown>(2)
    sparse[1] = Number.POSITIVE_INFINITY

    const issues = userDataCodec.validate({
      missing: undefined,
      invalidNumber: Number.NaN,
      sparse,
      dangerous: JSON.parse('{"__proto__":true}'),
    })

    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'UNSUPPORTED_TYPE',
          severity: 'error',
          path: '$.missing',
        }),
        expect.objectContaining({
          code: 'NON_FINITE_NUMBER',
          severity: 'error',
          path: '$.invalidNumber',
        }),
        expect.objectContaining({
          code: 'SPARSE_ARRAY',
          severity: 'error',
          path: '$.sparse[0]',
        }),
        expect.objectContaining({
          code: 'NON_FINITE_NUMBER',
          severity: 'error',
          path: '$.sparse[1]',
        }),
        expect.objectContaining({
          code: 'DANGEROUS_KEY',
          severity: 'error',
          path: '$.dangerous["__proto__"]',
        }),
      ]),
    )
  })

  it('preserves all validation issues on the thrown domain error', () => {
    const input = {
      first: undefined,
      second: Number.NaN,
      gltfExtensions: {},
    }

    let captured: unknown
    try {
      userDataCodec.normalize(input)
    } catch (error) {
      captured = error
    }

    expect(captured).toBeInstanceOf(UserDataValidationError)
    expect(captured).toEqual(
      expect.objectContaining({
        code: 'INVALID_USER_DATA',
        path: '$.first',
        issues: [
          expect.objectContaining({ code: 'UNSUPPORTED_TYPE' }),
          expect.objectContaining({ code: 'NON_FINITE_NUMBER' }),
          expect.objectContaining({
            code: 'GLTF_EXTENSIONS_PRESENT',
            severity: 'warning',
          }),
        ],
      }),
    )
  })

  it('clones validated userData without retaining nested references', () => {
    const source = {
      nested: {
        items: [{ value: 1 }],
      },
    }

    const clone = userDataCodec.clone(source)
    const clonedNested = clone.nested as JsonObject
    const clonedItems = clonedNested.items as JsonArray

    expect(clone).toEqual(source)
    expect(clone).not.toBe(source)
    expect(clonedNested).not.toBe(source.nested)
    expect(clonedItems).not.toBe(source.nested.items)
    expect(clonedItems[0]).not.toBe(source.nested.items[0])
  })

  it.each([
    ['rewrite', () => ({ hijacked: true })],
    ['primitive', () => 'hijacked'],
    [
      'throw',
      () => {
        throw new Error('Object.prototype.toJSON must not run')
      },
    ],
  ])(
    'isolates normalization from an Object.prototype.toJSON %s hook',
    (_caseName, hookResult) => {
      const previousDescriptor = Object.getOwnPropertyDescriptor(
        Object.prototype,
        'toJSON',
      )
      let hookCalls = 0
      let issues: UserDataValidationIssue[] | undefined
      let normalized: JsonObject | undefined
      let caught: unknown

      Object.defineProperty(Object.prototype, 'toJSON', {
        configurable: true,
        value() {
          hookCalls += 1
          return hookResult()
        },
      })

      try {
        issues = userDataCodec.validate({ safe: 1 })
        try {
          normalized = userDataCodec.normalize({ safe: 1 })
        } catch (error) {
          caught = error
        }
      } finally {
        if (previousDescriptor === undefined) {
          Reflect.deleteProperty(Object.prototype, 'toJSON')
        } else {
          Object.defineProperty(
            Object.prototype,
            'toJSON',
            previousDescriptor,
          )
        }
      }

      expect(issues).toEqual([])
      expect(caught).toBeUndefined()
      expect(normalized).toEqual({ safe: 1 })
      expect(hookCalls).toBe(0)
    },
  )

  it('isolates nested arrays from Array.prototype.toJSON hooks', () => {
    const previousDescriptor = Object.getOwnPropertyDescriptor(
      Array.prototype,
      'toJSON',
    )
    let hookCalls = 0
    let normalized: JsonObject | undefined
    let caught: unknown

    Object.defineProperty(Array.prototype, 'toJSON', {
      configurable: true,
      value() {
        hookCalls += 1
        throw new Error('Array.prototype.toJSON must not run')
      },
    })

    try {
      try {
        normalized = userDataCodec.normalize({
          items: [{ value: -0 }, 2],
        })
      } catch (error) {
        caught = error
      }
    } finally {
      if (previousDescriptor === undefined) {
        Reflect.deleteProperty(Array.prototype, 'toJSON')
      } else {
        Object.defineProperty(Array.prototype, 'toJSON', previousDescriptor)
      }
    }

    expect(caught).toBeUndefined()
    expect(normalized).toEqual({
      items: [{ value: 0 }, 2],
    })
    expect(hookCalls).toBe(0)
  })

  it('accepts shared references that do not form a cycle', () => {
    const shared = { nested: { value: 1 } }
    const input = { left: shared, right: shared }

    expect(userDataCodec.validate(input)).toEqual([])

    const normalized = userDataCodec.normalize(input)
    const left = normalized.left as JsonObject
    const right = normalized.right as JsonObject

    expect(normalized).toEqual(input)
    expect(left).not.toBe(right)
  })

  it.each([
    'dangerous-key',
    'non-finite',
    'self-cycle',
  ] as const)(
    'uses one stable capture when a Proxy later injects %s',
    (mutation) => {
      const stateful = createStatefulProxy(mutation)
      let normalized: JsonObject | undefined
      let caught: unknown

      try {
        normalized = userDataCodec.normalize(stateful.input)
      } catch (error) {
        caught = error
      }

      expect(caught).toBeUndefined()
      expect(normalized).toEqual({ safe: 1 })
      expect(
        Object.prototype.hasOwnProperty.call(normalized, '__proto__'),
      ).toBe(false)
      expect(stateful.ownKeysCalls()).toBe(1)
    },
  )

  it.each([
    'getPrototypeOf',
    'ownKeys',
    'getOwnPropertyDescriptor',
  ] as const)('converts a throwing Proxy %s trap into a domain issue', (trap) => {
    const rawError = new Error(`${trap} trap failed`)
    const handler: ProxyHandler<Record<string, unknown>> = {}

    if (trap === 'getPrototypeOf') {
      handler.getPrototypeOf = () => {
        throw rawError
      }
    } else if (trap === 'ownKeys') {
      handler.ownKeys = () => {
        throw rawError
      }
    } else {
      handler.getOwnPropertyDescriptor = () => {
        throw rawError
      }
    }

    const input = new Proxy<Record<string, unknown>>({ safe: 1 }, handler)
    let issues: UserDataValidationIssue[] | undefined
    let caught: unknown

    try {
      issues = userDataCodec.validate(input)
    } catch (error) {
      caught = error
    }

    expect(caught).toBeUndefined()
    expect(issues).toEqual([
      expect.objectContaining({
        code: 'UNSUPPORTED_TYPE',
        severity: 'error',
      }),
    ])
    expect(() => userDataCodec.normalize(input)).toThrow(
      UserDataValidationError,
    )
  })

  it('canonicalizes negative zero through a JSON round trip', () => {
    const normalized = userDataCodec.normalize({ value: -0 })

    expect(Object.is(normalized.value, 0)).toBe(true)
    expect(Object.is(normalized.value, -0)).toBe(false)
    expect(userDataCodec.equals({ value: -0 }, { value: 0 })).toBe(true)
  })

  it('compares object keys without order while preserving array order', () => {
    expect(
      userDataCodec.equals(
        { alpha: 1, nested: { beta: true, gamma: ['x', 'y'] } },
        { nested: { gamma: ['x', 'y'], beta: true }, alpha: 1 },
      ),
    ).toBe(true)

    expect(
      userDataCodec.equals(
        { alpha: 1, nested: { gamma: ['x', 'y'] } },
        { nested: { gamma: ['y', 'x'] }, alpha: 1 },
      ),
    ).toBe(false)
  })

  it('anchors the approved shared domain and port contracts', () => {
    const modelId = 'model-1' as ModelId
    const objectUuid = 'object-1' as ObjectUuid
    const batchId = 'batch-1' as BatchId
    const queueItemId = 'queue-1' as QueueItemId
    const bundleId = 'bundle-1' as ResourceBundleId
    const resourceFileId = 'resource-file-1' as ResourceFileId
    const token = {
      workspaceGeneration: 2,
      operationId: 'export-1',
    } satisfies OperationToken
    const source = {
      batchId,
      fileName: 'scene.glb',
      virtualPath: 'scene.glb',
      format: 'glb',
      byteLength: 64,
    } satisfies ModelSource
    const statistics = {
      nodeCount: 1,
      meshCount: 1,
      triangleCount: 12,
      pointCount: 0,
      materialCount: 1,
      textureCount: 0,
      animationCount: 0,
    } satisfies ModelStatistics
    const warning = {
      code: 'FORMAT_CONVERSION',
      message: 'Converted to GLB.',
      modelId,
      objectUuid,
      queueItemId,
      resourcePath: 'scene.glb',
    } satisfies EditorWarning
    const error = {
      code: 'INVALID_USER_DATA',
      severity: 'blocking',
      scope: { kind: 'object', modelId, uuid: objectUuid },
      userMessage: 'Invalid metadata.',
      technicalMessage: 'Validation failed.',
      resourcePath: 'scene.glb',
      recoverable: true,
    } satisfies EditorError
    const fileDescriptor = {
      resourceFileId,
      displayName: 'scene.glb',
      virtualPath: 'scene.glb',
      normalizedPath: 'scene.glb',
      extension: 'glb',
      byteLength: 64,
    } satisfies FileDescriptorDto
    const queueItem = {
      queueItemId,
      batchId,
      bundleId,
      mainFile: fileDescriptor,
      format: source.format,
      stableOrder: 0,
      attempt: 1,
      status: 'loading',
      phase: 'parsing',
      progress: null,
      warnings: [warning],
      error: null,
    } satisfies LoadQueueItem
    const queueItemDto = {
      queueItemId,
      batchId,
      bundleId,
      format: source.format,
      stableOrder: 0,
      attempt: 1,
      status: 'loading',
      phase: 'parsing',
      progress: null,
      warnings: [warning],
      error: null,
      mainFileName: 'scene.glb',
      mainFileSize: 64,
    } satisfies LoadQueueItemDto
    const resources = {
      geometries: new Set(),
      materials: new Set(),
      textures: new Set(),
      skeletons: new Set(),
    } satisfies CollectedModelResources
    const imported = {
      root: {} as ImportedModel['root'],
      animations: [] as ImportedModel['animations'],
      source,
      statistics,
      warnings: [warning],
      resources,
    } satisfies ImportedModel
    const summary = {
      modelId,
      sourceName: source.fileName,
      byteLength: source.byteLength,
      format: source.format,
      displayName: 'scene.glb',
      rootUuid: objectUuid,
      statistics,
      warningCount: 1,
      contentRevision: 1,
      exportedRevision: 0,
      isDirty: true,
    } satisfies ModelSummaryDto
    const treeNode = {
      key: objectUuid,
      kind: 'object',
      modelId,
      objectUuid,
      label: 'Scene',
      userDataKeyCount: 1,
      hasUserData: true,
      isModelRoot: true,
      isDirtyModel: true,
      searchableText: 'scene group metadata',
      children: [],
    } satisfies SceneTreeNodeDto
    const batchResult = {
      batchId,
      queuedItemIds: [queueItemId],
      unrecognizedFiles: [],
      warnings: [warning],
    } satisfies BatchAppendResult
    const engineEvent = {
      type: 'selection-rendered',
      uuid: objectUuid,
    } satisfies EngineEvent
    const queueEvent = {
      type: 'item-updated',
      queueItemId,
    } satisfies QueueEvent
    const selected = {
      uuid: objectUuid,
      modelId,
      name: 'Scene',
      objectType: 'Group',
      hierarchyPath: 'scene.glb / Scene',
    } satisfies SelectedObjectDto
    const updateResult = {
      changed: true,
      modelId,
      contentRevision: 1,
    } satisfies UserDataUpdateResult
    const feedback = {
      id: 'feedback-1',
      level: 'warning',
      title: 'Metadata warning',
      persistent: false,
    } satisfies FeedbackMessage
    const scope = { kind: 'model', modelId } satisfies ExportScope
    const artifact = {
      fileName: 'scene.glb',
      data: new ArrayBuffer(0),
      mimeType: 'model/gltf-binary',
      exportedRevisions: new Map([[modelId, 1]]),
      warnings: [warning],
    } satisfies ExportArtifact
    const draftContext = {
      currentUuid: objectUuid,
      currentModelId: modelId,
      reason: { kind: 'export', scope },
    } satisfies DraftConfirmationContext
    const confirmationGateway = {
      async resolveDraft() {
        return 'apply' as const
      },
      async confirmDiscardDirtyModels() {
        return true
      },
      async confirmExportWarnings() {
        return true
      },
    } satisfies ConfirmationGateway
    const downloadPort = {
      async download(artifact: ExportArtifact, downloadToken: OperationToken) {
        expect(artifact.mimeType).toBe('model/gltf-binary')
        expect(downloadToken).toBe(token)
      },
      dispose() {},
    } satisfies DownloadPort

    const validationCodes = {
      ROOT_NOT_OBJECT: true,
      UNSUPPORTED_TYPE: true,
      NON_FINITE_NUMBER: true,
      SPARSE_ARRAY: true,
      CIRCULAR_REFERENCE: true,
      NON_PLAIN_OBJECT: true,
      DANGEROUS_KEY: true,
      GLTF_EXTENSIONS_PRESENT: true,
    } satisfies Record<UserDataValidationCode, true>
    const errorCodes = {
      NO_SUPPORTED_MAIN_FILE: true,
      UNSUPPORTED_FORMAT: true,
      MISSING_DEPENDENCY: true,
      AMBIGUOUS_DEPENDENCY: true,
      REMOTE_DEPENDENCY_BLOCKED: true,
      FILE_READ_FAILED: true,
      MODEL_PARSE_FAILED: true,
      WEBGL_INITIALIZATION_FAILED: true,
      INVALID_USER_DATA: true,
      EXPORT_PREFLIGHT_FAILED: true,
      EXPORT_GENERATION_FAILED: true,
      DOWNLOAD_CREATION_FAILED: true,
    } satisfies Record<EditorErrorCode, true>
    const validationIssue = {
      path: '$.value',
      code: 'NON_FINITE_NUMBER',
      severity: 'error',
      message: 'Numbers must be finite.',
    } satisfies UserDataValidationIssue

    expect({
      artifact,
      batchResult,
      confirmationGateway,
      downloadPort,
      draftContext,
      engineEvent,
      error,
      errorCodes,
      feedback,
      imported,
      queueEvent,
      queueItem,
      queueItemDto,
      selected,
      summary,
      token,
      treeNode,
      updateResult,
      validationCodes,
      validationIssue,
    }).toBeDefined()
  })
})
