import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { describe, expect, it, vi } from 'vitest'

import {
  cloneModelRootForExport,
  GlbExportService,
} from '@/services/export/GlbExportService'
import type {
  BatchId,
  ExportModelSource,
  ModelId,
  ModelSource,
  ModelView,
  OperationToken,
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

function parseGlbJson(buffer: ArrayBuffer): {
  nodes?: Array<{
    name?: string
    extras?: Record<string, unknown>
    extensions?: Record<string, unknown>
  }>
  extensionsUsed?: string[]
} {
  const view = new DataView(buffer)
  expect(view.getUint32(0, true)).toBe(0x46546c67)
  expect(view.getUint32(12, true)).toBeGreaterThan(0)
  expect(view.getUint32(16, true)).toBe(0x4e4f534a)
  const jsonLength = view.getUint32(12, true)
  const jsonBytes = new Uint8Array(buffer, 20, jsonLength)
  return JSON.parse(new TextDecoder().decode(jsonBytes)) as {
    nodes?: Array<{
      name?: string
      extras?: Record<string, unknown>
      extensions?: Record<string, unknown>
    }>
    extensionsUsed?: string[]
  }
}

async function reloadGlb(data: ArrayBuffer): Promise<THREE.Group> {
  const loaded = await new GLTFLoader().parseAsync(data, '')
  return loaded.scene
}

const token: OperationToken = {
  workspaceGeneration: 4,
  operationId: 'export-roundtrip',
}

describe('GLB userData export round-trip', () => {
  it('preserves root, hidden child, and gltfExtensions metadata as extras without node extensions', async () => {
    const id = modelId('model-1')
    const root = new THREE.Group()
    root.name = 'MachineRoot'
    root.userData = {
      assetId: 'machine-7',
      nested: { enabled: true, limits: [1, 2, 3] },
    }
    const hiddenChild = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial(),
    )
    hiddenChild.name = 'HiddenPart'
    hiddenChild.visible = false
    hiddenChild.userData = {
      role: 'guard',
      gltfExtensions: {
        EXT_editor_private: { source: 'metadata' },
      },
    }
    root.add(hiddenChild)
    const editorHelper = new THREE.AxesHelper()
    editorHelper.name = 'EditorOnlyHelper'
    const assertTokenCurrent = vi.fn()
    const service = new GlbExportService(
      source([
        modelView(id, root, {
          fileName: 'machine.fbx',
          format: 'fbx',
          revision: 8,
        }),
      ]),
      { assertTokenCurrent },
    )

    const artifact = await service.export({
      scope: { kind: 'model', modelId: id },
      token,
    })

    expect(artifact.fileName).toBe('machine-edited.glb')
    expect(artifact.mimeType).toBe('model/gltf-binary')
    expect(artifact.exportedRevisions).toEqual(new Map([[id, 8]]))
    expect(artifact.warnings.map((warning) => warning.code)).toEqual(
      expect.arrayContaining([
        'FORMAT_CONVERSION',
        'GLTF_EXTENSIONS_PRESENT',
      ]),
    )
    expect(assertTokenCurrent).toHaveBeenNthCalledWith(1, token)
    expect(assertTokenCurrent).toHaveBeenNthCalledWith(2, token)

    const json = parseGlbJson(artifact.data)
    const childNode = json.nodes?.find((node) => node.name === 'HiddenPart')
    expect(childNode?.extras).toEqual(hiddenChild.userData)
    expect(childNode?.extensions).toBeUndefined()
    expect(json.extensionsUsed).not.toContain('EXT_editor_private')

    const reloaded = await reloadGlb(artifact.data)
    const reloadedRoot = reloaded.getObjectByName('MachineRoot')
    const reloadedChild = reloaded.getObjectByName('HiddenPart')
    expect(reloadedRoot?.userData).toEqual(root.userData)
    expect(reloadedChild?.userData).toEqual(hiddenChild.userData)
    expect(reloadedChild).toBeDefined()
    expect(reloaded.getObjectByName(editorHelper.name)).toBeUndefined()

    expect(root.parent).toBeNull()
    expect(hiddenChild.parent).toBe(root)
    expect(root.userData).toEqual({
      assetId: 'machine-7',
      nested: { enabled: true, limits: [1, 2, 3] },
    })
  })

  it('exports all model roots once in source order with independent metadata and revisions', async () => {
    const firstId = modelId('model-1')
    const secondId = modelId('model-2')
    const firstRoot = new THREE.Group()
    firstRoot.name = 'FirstRoot'
    firstRoot.userData = { order: 1 }
    const secondRoot = new THREE.Group()
    secondRoot.name = 'SecondRoot'
    secondRoot.userData = { order: 2 }
    const service = new GlbExportService(
      source([
        modelView(firstId, firstRoot, { revision: 2 }),
        modelView(secondId, secondRoot, { revision: 5 }),
      ]),
    )

    const artifact = await service.export({
      scope: { kind: 'all' },
      token,
    })
    const reloaded = await reloadGlb(artifact.data)

    expect(artifact.fileName).toBe('models-edited.glb')
    expect(artifact.exportedRevisions).toEqual(
      new Map([
        [firstId, 2],
        [secondId, 5],
      ]),
    )
    expect(reloaded.children.map((child) => child.name)).toEqual([
      'FirstRoot',
      'SecondRoot',
    ])
    expect(reloaded.children.map((child) => child.userData)).toEqual([
      { order: 1 },
      { order: 2 },
    ])
  })

  it('uses an isolated skeleton-aware clone whose skinned mesh points only at cloned bones', () => {
    const root = new THREE.Group()
    const bone = new THREE.Bone()
    bone.name = 'RootBone'
    root.add(bone)
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3),
    )
    geometry.setAttribute(
      'skinIndex',
      new THREE.Uint16BufferAttribute(
        [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        4,
      ),
    )
    geometry.setAttribute(
      'skinWeight',
      new THREE.Float32BufferAttribute(
        [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
        4,
      ),
    )
    const skinnedMesh = new THREE.SkinnedMesh(
      geometry,
      new THREE.MeshStandardMaterial(),
    )
    skinnedMesh.name = 'SkinnedPart'
    skinnedMesh.add(bone)
    root.add(skinnedMesh)
    skinnedMesh.bind(new THREE.Skeleton([bone]))
    root.userData = { rig: 'source' }

    const clone = cloneModelRootForExport(root)
    const clonedMesh = clone.getObjectByName('SkinnedPart') as
      | THREE.SkinnedMesh
      | undefined
    const clonedBone = clone.getObjectByName('RootBone') as
      | THREE.Bone
      | undefined

    expect(clone).not.toBe(root)
    expect(clonedMesh).toBeDefined()
    expect(clonedBone).toBeDefined()
    expect(clonedMesh?.skeleton).not.toBe(skinnedMesh.skeleton)
    expect(clonedMesh?.skeleton.bones).toEqual([clonedBone])
    expect(clonedMesh?.skeleton.bones).not.toContain(bone)
    expect(clone.userData).toEqual(root.userData)
    expect(clone.userData).not.toBe(root.userData)
  })
})
