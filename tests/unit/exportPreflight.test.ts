import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import {
  resolveExportModels,
  runExportPreflight,
} from '@/services/export/exportPreflight'
import type {
  BatchId,
  ExportModelSource,
  ExportScope,
  ModelId,
  ModelSource,
  ModelView,
} from '@/types/editor'

function modelId(value: string): ModelId {
  return value as ModelId
}

function modelView(
  id: ModelId,
  root: THREE.Object3D,
  options: {
    fileName?: string
    format?: ModelSource['format']
    animations?: THREE.AnimationClip[]
    revision?: number
  } = {},
): ModelView {
  const fileName = options.fileName ?? `${id}.glb`
  return {
    modelId: id,
    instanceOrdinal: Number.parseInt(id.replace(/\D/gu, ''), 10) || 1,
    source: {
      batchId: 'batch-export' as BatchId,
      fileName,
      virtualPath: fileName,
      format: options.format ?? 'glb',
      byteLength: 64,
    },
    root,
    animations: options.animations ?? [],
    statistics: {
      nodeCount: 1,
      meshCount: 0,
      triangleCount: 0,
      pointCount: 0,
      materialCount: 0,
      textureCount: 0,
      animationCount: options.animations?.length ?? 0,
    },
    warnings: [],
    contentRevision: options.revision ?? 0,
    exportedRevision: 0,
  }
}

function source(models: readonly ModelView[]): ExportModelSource {
  const byId = new Map(models.map((model) => [model.modelId, model]))
  return {
    listModels: () => models,
    getModel: (id) => byId.get(id),
  }
}

describe('export scope resolution', () => {
  it('selects one explicit model or every model in stable source order', () => {
    const first = modelView(modelId('model-1'), new THREE.Group())
    const second = modelView(modelId('model-2'), new THREE.Group())
    const models = source([first, second])

    expect(
      resolveExportModels(models, {
        kind: 'model',
        modelId: second.modelId,
      }),
    ).toEqual([second])
    expect(resolveExportModels(models, { kind: 'all' })).toEqual([
      first,
      second,
    ])
  })

  it.each([
    [
      'an unknown explicit model',
      { kind: 'model', modelId: modelId('model-missing') } as ExportScope,
      source([]),
    ],
    ['an empty all scope', { kind: 'all' } as ExportScope, source([])],
  ])('blocks %s with a workspace-safe preflight error', (_label, scope, models) => {
    const result = runExportPreflight(models, scope)

    expect(result.canExport).toBe(false)
    expect(result.modelIds).toEqual([])
    expect(result.errors).toEqual([
      expect.objectContaining({
        code: 'EXPORT_PREFLIGHT_FAILED',
        severity: 'blocking',
        recoverable: true,
      }),
    ])
  })
})

describe('export metadata preflight', () => {
  it('reports invalid root and child userData at precise model/object scopes', () => {
    const id = modelId('model-1')
    const root = new THREE.Group()
    const child = new THREE.Group()
    root.add(child)
    root.userData = { invalidRoot: Number.NaN }
    child.userData = { invalidChild: undefined }

    const result = runExportPreflight(source([modelView(id, root)]), {
      kind: 'model',
      modelId: id,
    })

    expect(result.canExport).toBe(false)
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'INVALID_USER_DATA',
          scope: { kind: 'model', modelId: id },
          technicalMessage: expect.stringContaining('$.invalidRoot'),
        }),
        expect.objectContaining({
          code: 'INVALID_USER_DATA',
          scope: {
            kind: 'object',
            modelId: id,
            uuid: child.uuid,
          },
          technicalMessage: expect.stringContaining('$.invalidChild'),
        }),
      ]),
    )
  })

  it('warns for shader materials, source conversion, gltfExtensions, duplicate clips, and ambiguous track targets', () => {
    const firstId = modelId('model-1')
    const secondId = modelId('model-2')
    const firstRoot = new THREE.Group()
    const secondRoot = new THREE.Group()
    const firstJoint = new THREE.Group()
    const secondJoint = new THREE.Group()
    firstJoint.name = 'Joint'
    secondJoint.name = 'Joint'
    firstJoint.userData = {
      gltfExtensions: {
        EXT_example: { enabled: true },
      },
    }
    firstRoot.add(
      firstJoint,
      new THREE.Mesh(
        new THREE.BufferGeometry(),
        new THREE.ShaderMaterial(),
      ),
    )
    secondRoot.add(secondJoint)
    const firstClip = new THREE.AnimationClip('idle', 1, [
      new THREE.VectorKeyframeTrack(
        'Joint.position',
        [0, 1],
        [0, 0, 0, 1, 0, 0],
      ),
    ])
    const secondClip = new THREE.AnimationClip('idle', 1, [])
    const models = source([
      modelView(firstId, firstRoot, {
        format: 'fbx',
        animations: [firstClip],
      }),
      modelView(secondId, secondRoot, {
        format: 'obj',
        animations: [secondClip],
      }),
    ])

    const result = runExportPreflight(models, { kind: 'all' })
    const codes = result.warnings.map((warning) => warning.code)

    expect(result.canExport).toBe(true)
    expect(result.errors).toEqual([])
    expect(codes).toEqual(
      expect.arrayContaining([
        'SHADER_MATERIAL_UNSUPPORTED',
        'FORMAT_CONVERSION',
        'GLTF_EXTENSIONS_PRESENT',
        'DUPLICATE_ANIMATION_NAME',
        'AMBIGUOUS_ANIMATION_TRACK_TARGET',
      ]),
    )
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'SHADER_MATERIAL_UNSUPPORTED',
          modelId: firstId,
        }),
        expect.objectContaining({
          code: 'GLTF_EXTENSIONS_PRESENT',
          modelId: firstId,
          objectUuid: firstJoint.uuid,
        }),
      ]),
    )
  })

  it('does not issue format-conversion warnings for glb or gltf sources', () => {
    const models = source([
      modelView(modelId('model-1'), new THREE.Group(), { format: 'glb' }),
      modelView(modelId('model-2'), new THREE.Group(), { format: 'gltf' }),
    ])

    const result = runExportPreflight(models, { kind: 'all' })

    expect(result.canExport).toBe(true)
    expect(result.warnings.map((warning) => warning.code)).not.toContain(
      'FORMAT_CONVERSION',
    )
  })

  it('iterates a 10k-deep model without overflowing the JavaScript stack', () => {
    const id = modelId('model-1')
    const root = new THREE.Group()
    let parent = root
    for (let index = 0; index < 10_000; index += 1) {
      const child = new THREE.Group()
      parent.children.push(child)
      child.parent = parent
      parent = child
    }

    expect(() =>
      runExportPreflight(source([modelView(id, root)]), {
        kind: 'model',
        modelId: id,
      }),
    ).not.toThrow()
  })

  it('turns corrupt cyclic graphs and throwing traversal access into scoped blocking errors', () => {
    const cycleId = modelId('model-1')
    const cycleRoot = new THREE.Group()
    const cycleChild = new THREE.Group()
    cycleRoot.children.push(cycleChild)
    cycleChild.parent = cycleRoot
    cycleChild.children.push(cycleRoot)

    const throwingId = modelId('model-2')
    const throwingRoot = new THREE.Group()
    Object.defineProperty(throwingRoot, 'children', {
      configurable: true,
      get() {
        throw new Error('children access failed')
      },
    })

    const result = runExportPreflight(
      source([
        modelView(cycleId, cycleRoot),
        modelView(throwingId, throwingRoot),
      ]),
      { kind: 'all' },
    )

    expect(result.canExport).toBe(false)
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'EXPORT_PREFLIGHT_FAILED',
          scope: { kind: 'model', modelId: cycleId },
        }),
        expect.objectContaining({
          code: 'EXPORT_PREFLIGHT_FAILED',
          scope: { kind: 'model', modelId: throwingId },
          technicalMessage: expect.stringContaining('children access failed'),
        }),
      ]),
    )
  })
})
