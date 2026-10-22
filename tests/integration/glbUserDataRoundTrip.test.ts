import * as THREE from 'three'
import type { GLTFExporterOptions } from 'three/addons/exporters/GLTFExporter.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { describe, expect, it, vi } from 'vitest'

import { EditorEngine } from '@/editor/EditorEngine'
import {
  cloneModelRootForExport,
  ExportGenerationError,
  ExportPreflightError,
  GlbExportService,
} from '@/services/export/GlbExportService'
import type {
  BatchId,
  ExportModelSource,
  ImportedModel,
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

function createSkinnedMesh(name: string): THREE.SkinnedMesh {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([0, 0, 0], 3),
  )
  geometry.setAttribute(
    'skinIndex',
    new THREE.Uint16BufferAttribute([0, 0, 0, 0], 4),
  )
  geometry.setAttribute(
    'skinWeight',
    new THREE.Float32BufferAttribute([1, 0, 0, 0], 4),
  )
  const mesh = new THREE.SkinnedMesh(
    geometry,
    new THREE.MeshStandardMaterial(),
  )
  mesh.name = name
  return mesh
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

async function reloadGlbWithAnimations(
  data: ArrayBuffer,
): Promise<Awaited<ReturnType<GLTFLoader['parseAsync']>>> {
  return new GLTFLoader().parseAsync(data, '')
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
    const rootNode = json.nodes?.find((node) => node.name === 'MachineRoot')
    const childNode = json.nodes?.find((node) => node.name === 'HiddenPart')
    expect(rootNode?.extras).toEqual(root.userData)
    expect(childNode?.extras).toEqual(hiddenChild.userData)
    expect(childNode?.extensions).toBeUndefined()
    expect(json.extensionsUsed ?? []).not.toContain('EXT_editor_private')

    const reloaded = await reloadGlb(artifact.data)
    const reloadedRoot = reloaded.getObjectByName('MachineRoot')
    const reloadedChild = reloaded.getObjectByName('HiddenPart')
    // GLTFLoader records the glTF node name in userData.name before assigning
    // extras. Raw extras above prove exact serialization; these assertions
    // prove every authored field survives the production loader round-trip.
    expect(reloadedRoot?.userData).toMatchObject(root.userData)
    expect(reloadedChild?.userData).toMatchObject(hiddenChild.userData)
    expect(reloadedChild).toBeDefined()
    expect(reloaded.getObjectByName(editorHelper.name)).toBeUndefined()

    expect(root.parent).toBeNull()
    expect(hiddenChild.parent).toBe(root)
    expect(root.userData).toEqual({
      assetId: 'machine-7',
      nested: { enabled: true, limits: [1, 2, 3] },
    })
  })

  it('round-trips edited child transforms while excluding every editor helper from the GLB', async () => {
    const engine = new EditorEngine()
    const root = new THREE.Group()
    root.name = 'TransformRoot'
    const geometry = new THREE.BoxGeometry()
    const material = new THREE.MeshStandardMaterial()
    const part = new THREE.Mesh(geometry, material)
    part.name = 'SeparatedPart'
    root.add(part)
    const imported: ImportedModel = {
      root,
      animations: [],
      source: {
        batchId: 'batch-transform' as BatchId,
        fileName: 'transform.glb',
        virtualPath: 'transform.glb',
        format: 'glb',
        byteLength: 128,
      },
      statistics: {
        nodeCount: 2,
        meshCount: 1,
        triangleCount: 12,
        pointCount: 0,
        materialCount: 1,
        textureCount: 0,
        animationCount: 0,
      },
      warnings: [],
      resources: {
        geometries: new Set([geometry]),
        materials: new Set([material]),
        textures: new Set(),
        skeletons: new Set(),
      },
    }
    const id = engine.registerModel(imported)
    part.position.set(4.5, -2.25, 1.75)
    part.rotation.set(0.2, -0.4, 0.7)
    part.scale.set(1.5, 0.75, 2.25)
    part.userData = { separated: true }
    const expectedQuaternion = part.quaternion.clone()
    const service = new GlbExportService(engine)

    const artifact = await service.export({
      scope: { kind: 'model', modelId: id },
      token,
    })
    const reloaded = await reloadGlb(artifact.data)
    const reloadedPart = reloaded.getObjectByName('SeparatedPart')

    expect(
      reloadedPart?.position.distanceTo(
        new THREE.Vector3(4.5, -2.25, 1.75),
      ),
    ).toBeLessThan(1e-6)
    expect(reloadedPart?.quaternion.angleTo(expectedQuaternion)).toBeLessThan(
      1e-6,
    )
    expect(
      reloadedPart?.scale.distanceTo(
        new THREE.Vector3(1.5, 0.75, 2.25),
      ),
    ).toBeLessThan(1e-6)
    expect(reloadedPart?.userData).toMatchObject({ separated: true })
    for (const helperName of [
      'editor-grid-helper',
      'editor-axes-helper',
      'editor-transform-controls',
    ]) {
      expect(reloaded.getObjectByName(helperName)).toBeUndefined()
    }

    engine.dispose()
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
    expect(reloaded.children[0]?.userData).toMatchObject({ order: 1 })
    expect(reloaded.children[1]?.userData).toMatchObject({ order: 2 })
  })

  it('round-trips every model animation when exporting multiple roots', async () => {
    const firstId = modelId('model-1')
    const secondId = modelId('model-2')
    const firstRoot = new THREE.Group()
    firstRoot.name = 'FirstAnimatedRoot'
    const secondRoot = new THREE.Group()
    secondRoot.name = 'SecondAnimatedRoot'
    const firstClip = new THREE.AnimationClip('FirstMove', 1, [
      new THREE.VectorKeyframeTrack(
        'FirstAnimatedRoot.position',
        [0, 1],
        [0, 0, 0, 1, 0, 0],
      ),
    ])
    const secondClip = new THREE.AnimationClip('SecondScale', 1, [
      new THREE.VectorKeyframeTrack(
        'SecondAnimatedRoot.scale',
        [0, 1],
        [1, 1, 1, 2, 2, 2],
      ),
    ])
    const firstAnimations = [firstClip]
    const secondAnimations = [secondClip]
    const first = modelView(firstId, firstRoot, {
      animations: firstAnimations,
    })
    const second = modelView(secondId, secondRoot, {
      animations: secondAnimations,
    })
    const service = new GlbExportService(source([first, second]))

    const artifact = await service.export({
      scope: { kind: 'all' },
      token,
    })
    const reloaded = await new GLTFLoader().parseAsync(artifact.data, '')

    expect(reloaded.animations.map((clip) => clip.name)).toEqual([
      'FirstMove',
      'SecondScale',
    ])
    expect(
      reloaded.animations.flatMap((clip) =>
        clip.tracks.map((track) => track.name),
      ),
    ).toEqual([
      'FirstAnimatedRoot.position',
      'SecondAnimatedRoot.scale',
    ])
    expect(first.animations).toBe(firstAnimations)
    expect(second.animations).toBe(secondAnimations)
    expect(firstAnimations).toEqual([firstClip])
    expect(secondAnimations).toEqual([secondClip])
    expect(firstClip.tracks).toHaveLength(1)
    expect(secondClip.tracks).toHaveLength(1)
  })

  it('round-trips UUID-targeted animations for unnamed single and multiple roots without mutating source clips', async () => {
    const firstId = modelId('model-1')
    const secondId = modelId('model-2')
    const firstRoot = new THREE.Group()
    const secondRoot = new THREE.Group()
    const firstTrack = new THREE.VectorKeyframeTrack(
      `${firstRoot.uuid}.position`,
      [0, 1],
      [0, 0, 0, 1, 0, 0],
    )
    const secondTrack = new THREE.VectorKeyframeTrack(
      `${secondRoot.uuid}.scale`,
      [0, 1],
      [1, 1, 1, 2, 2, 2],
    )
    const firstClip = new THREE.AnimationClip(
      'AnonymousSingleMove',
      1,
      [firstTrack],
    )
    const secondClip = new THREE.AnimationClip(
      'AnonymousSecondScale',
      1,
      [secondTrack],
    )
    const singleService = new GlbExportService(
      source([
        modelView(firstId, firstRoot, {
          animations: [firstClip],
        }),
      ]),
    )

    const singleArtifact = await singleService.export({
      scope: { kind: 'model', modelId: firstId },
      token,
    })
    const singleReloaded = await reloadGlbWithAnimations(
      singleArtifact.data,
    )

    expect(singleReloaded.animations).toHaveLength(1)
    expect(singleReloaded.animations[0]?.tracks).toHaveLength(1)
    expect(singleReloaded.animations[0]?.tracks[0]?.name).toMatch(
      /\.position$/u,
    )

    const multipleService = new GlbExportService(
      source([
        modelView(firstId, firstRoot, {
          animations: [firstClip],
        }),
        modelView(secondId, secondRoot, {
          animations: [secondClip],
        }),
      ]),
    )
    const multipleArtifact = await multipleService.export({
      scope: { kind: 'all' },
      token,
    })
    const multipleReloaded = await reloadGlbWithAnimations(
      multipleArtifact.data,
    )

    expect(
      multipleReloaded.animations.map((clip) => clip.tracks.length),
    ).toEqual([1, 1])
    expect(firstClip.tracks).toEqual([firstTrack])
    expect(secondClip.tracks).toEqual([secondTrack])
    expect(firstTrack.name).toBe(`${firstRoot.uuid}.position`)
    expect(secondTrack.name).toBe(`${secondRoot.uuid}.scale`)
  })

  it('round-trips an unnamed Bone UUID animation through a skeleton-aware clone', async () => {
    const id = modelId('model-1')
    const root = new THREE.Group()
    const bone = new THREE.Bone()
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0], 3),
    )
    geometry.setAttribute(
      'skinIndex',
      new THREE.Uint16BufferAttribute([0, 0, 0, 0], 4),
    )
    geometry.setAttribute(
      'skinWeight',
      new THREE.Float32BufferAttribute([1, 0, 0, 0], 4),
    )
    const skinnedMesh = new THREE.SkinnedMesh(
      geometry,
      new THREE.MeshStandardMaterial(),
    )
    skinnedMesh.add(bone)
    skinnedMesh.bind(new THREE.Skeleton([bone]))
    root.add(skinnedMesh)
    const track = new THREE.QuaternionKeyframeTrack(
      `${bone.uuid}.quaternion`,
      [0, 1],
      [0, 0, 0, 1, 0, 0.7071068, 0, 0.7071068],
    )
    const clip = new THREE.AnimationClip('AnonymousBoneTurn', 1, [track])
    const service = new GlbExportService(
      source([modelView(id, root, { animations: [clip] })]),
    )

    const artifact = await service.export({
      scope: { kind: 'model', modelId: id },
      token,
    })
    const reloaded = await reloadGlbWithAnimations(artifact.data)

    expect(reloaded.animations).toHaveLength(1)
    expect(reloaded.animations[0]?.tracks).toHaveLength(1)
    expect(reloaded.animations[0]?.tracks[0]?.name).toMatch(
      /\.quaternion$/u,
    )
    expect(clip.tracks).toEqual([track])
    expect(track.name).toBe(`${bone.uuid}.quaternion`)
  })

  it('uses one immutable source snapshot for preflight, cloning, revisions, and export', async () => {
    const id = modelId('model-1')
    const validatedRoot = new THREE.Group()
    validatedRoot.userData = { version: 'validated' }
    const changedRoot = new THREE.Group()
    changedRoot.userData = { invalid: 1n }
    let reads = 0
    const statefulSource: ExportModelSource = {
      listModels: () => {
        reads += 1
        return reads === 1
          ? [modelView(id, validatedRoot, { revision: 2 })]
          : [modelView(id, changedRoot, { revision: 9 })]
      },
      getModel: () => undefined,
    }
    let capturedUserData: unknown
    const service = new GlbExportService(statefulSource, {
      exporterFactory: () => ({
        parseAsync: async (input) => {
          const roots = Array.isArray(input) ? input : [input]
          capturedUserData = roots[0]?.userData
          return new ArrayBuffer(8)
        },
      }),
    })

    const artifact = await service.export({
      scope: { kind: 'all' },
      token,
    })

    expect(reads).toBe(1)
    expect(capturedUserData).toEqual({ version: 'validated' })
    expect(artifact.exportedRevisions).toEqual(new Map([[id, 2]]))
  })

  it('does not invoke the exporter for an empty all scope', async () => {
    const parseAsync = vi.fn(
      async (
        input: THREE.Object3D | THREE.Object3D[],
        options?: GLTFExporterOptions,
      ) => {
        void input
        void options
        return new ArrayBuffer(8)
      },
    )
    const service = new GlbExportService(source([]), {
      exporterFactory: () => ({ parseAsync }),
    })

    await expect(
      service.export({
        scope: { kind: 'all' },
        token,
      }),
    ).rejects.toBeInstanceOf(ExportPreflightError)
    expect(parseAsync).not.toHaveBeenCalled()
  })

  it('uses a flat animation list for one root without mutating its source list', async () => {
    const id = modelId('model-1')
    const root = new THREE.Group()
    root.name = 'SingleAnimatedRoot'
    const clip = new THREE.AnimationClip('SingleMove', 1, [
      new THREE.VectorKeyframeTrack(
        'SingleAnimatedRoot.position',
        [0, 1],
        [0, 0, 0, 1, 0, 0],
      ),
    ])
    const animations = [clip]
    const model = modelView(id, root, { animations })
    const parseAsync = vi.fn(
      async (
        input: THREE.Object3D | THREE.Object3D[],
        options?: GLTFExporterOptions,
      ) => {
        void input
        void options
        return new ArrayBuffer(8)
      },
    )
    const service = new GlbExportService(source([model]), {
      exporterFactory: () => ({ parseAsync }),
    })

    await service.export({
      scope: { kind: 'model', modelId: id },
      token,
    })

    expect(parseAsync).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({
        animations: [clip],
      }),
    )
    expect(model.animations).toBe(animations)
    expect(animations).toEqual([clip])
    expect(root.parent).toBeNull()
  })

  it('uses one animation list per root without mutating any model list', async () => {
    const firstRoot = new THREE.Group()
    const secondRoot = new THREE.Group()
    const firstClip = new THREE.AnimationClip('FirstMove', 1, [])
    const secondClip = new THREE.AnimationClip('SecondMove', 1, [])
    const firstAnimations = [firstClip]
    const secondAnimations = [secondClip]
    const first = modelView(modelId('model-1'), firstRoot, {
      animations: firstAnimations,
    })
    const second = modelView(modelId('model-2'), secondRoot, {
      animations: secondAnimations,
    })
    const parseAsync = vi.fn(
      async (
        input: THREE.Object3D | THREE.Object3D[],
        options?: GLTFExporterOptions,
      ) => {
        void input
        void options
        return new ArrayBuffer(8)
      },
    )
    const service = new GlbExportService(source([first, second]), {
      exporterFactory: () => ({ parseAsync }),
    })

    await service.export({
      scope: { kind: 'all' },
      token,
    })

    expect(parseAsync).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({
        animations: [[firstClip], [secondClip]],
      }),
    )
    expect(first.animations).toBe(firstAnimations)
    expect(second.animations).toBe(secondAnimations)
    expect(firstAnimations).toEqual([firstClip])
    expect(secondAnimations).toEqual([secondClip])
    expect(firstRoot.parent).toBeNull()
    expect(secondRoot.parent).toBeNull()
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

  it('iteratively exports a 10k-deep skinned hierarchy without mutating its live skeleton', async () => {
    const id = modelId('model-deep-skinned')
    const root = new THREE.Group()
    root.name = 'DeepSkinnedRoot'
    let parent = root
    for (let index = 0; index < 10_000; index += 1) {
      const child = new THREE.Group()
      parent.children.push(child)
      child.parent = parent
      parent = child
    }

    const bone = new THREE.Bone()
    bone.name = 'DeepLeafBone'
    const mesh = createSkinnedMesh('DeepLeafMesh')
    parent.add(bone, mesh)
    const sourceSkeleton = new THREE.Skeleton([bone])
    const sourceBindMatrix = new THREE.Matrix4().makeTranslation(3, 4, 5)
    mesh.bind(sourceSkeleton, sourceBindMatrix)
    const sourceBoneUuid = bone.uuid
    const sourceMeshUuid = mesh.uuid
    let exportedRoot: THREE.Object3D | undefined
    const service = new GlbExportService(
      source([modelView(id, root)]),
      {
        exporterFactory: () => ({
          parseAsync: async (input) => {
            exportedRoot = (Array.isArray(input) ? input : [input])[0]
            return new ArrayBuffer(8)
          },
        }),
      },
    )

    await expect(
      service.export({
        scope: { kind: 'model', modelId: id },
        token,
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        mimeType: 'model/gltf-binary',
      }),
    )

    expect(exportedRoot).toBeDefined()
    let exportedLeaf = exportedRoot
    for (let depth = 0; depth < 10_000; depth += 1) {
      exportedLeaf = exportedLeaf?.children[0]
    }
    const exportedBone = exportedLeaf?.getObjectByName('DeepLeafBone')
    const exportedMesh = exportedLeaf?.getObjectByName(
      'DeepLeafMesh',
    ) as THREE.SkinnedMesh | undefined

    expect(exportedBone).toBeInstanceOf(THREE.Bone)
    expect(exportedBone?.uuid).toBe(sourceBoneUuid)
    expect(exportedMesh?.uuid).toBe(sourceMeshUuid)
    expect(exportedMesh?.skeleton).not.toBe(sourceSkeleton)
    expect(exportedMesh?.skeleton.bones).toEqual([exportedBone])
    expect(exportedMesh?.bindMatrix.equals(sourceBindMatrix)).toBe(true)
    expect(mesh.skeleton).toBe(sourceSkeleton)
    expect(sourceSkeleton.bones).toEqual([bone])
    expect(bone.uuid).toBe(sourceBoneUuid)
    expect(mesh.uuid).toBe(sourceMeshUuid)
    expect(root.parent).toBeNull()
  })

  it('preserves shared skeleton relationships across multiple isolated skinned clones', () => {
    const root = new THREE.Group()
    const bone = new THREE.Bone()
    bone.name = 'SharedBone'
    const firstMesh = createSkinnedMesh('FirstSkin')
    const secondMesh = createSkinnedMesh('SecondSkin')
    root.add(bone, firstMesh, secondMesh)
    const sharedSkeleton = new THREE.Skeleton([bone])
    const firstBindMatrix = new THREE.Matrix4().makeTranslation(1, 0, 0)
    const secondBindMatrix = new THREE.Matrix4().makeTranslation(0, 2, 0)
    firstMesh.bind(sharedSkeleton, firstBindMatrix)
    secondMesh.bind(sharedSkeleton, secondBindMatrix)

    const clone = cloneModelRootForExport(root)
    const clonedBone = clone.getObjectByName('SharedBone') as
      | THREE.Bone
      | undefined
    const clonedFirst = clone.getObjectByName(
      'FirstSkin',
    ) as THREE.SkinnedMesh
    const clonedSecond = clone.getObjectByName(
      'SecondSkin',
    ) as THREE.SkinnedMesh

    expect(clonedBone?.isBone).toBe(true)
    expect(clonedFirst.skeleton).toBe(clonedSecond.skeleton)
    expect(clonedFirst.skeleton).not.toBe(sharedSkeleton)
    expect(clonedFirst.skeleton.bones).toEqual([clonedBone])
    expect(clonedFirst.bindMatrix.equals(firstBindMatrix)).toBe(true)
    expect(clonedSecond.bindMatrix.equals(secondBindMatrix)).toBe(true)
    expect(clonedFirst.geometry).toBe(firstMesh.geometry)
    expect(clonedSecond.material).toBe(secondMesh.material)
    expect(firstMesh.skeleton).toBe(sharedSkeleton)
    expect(secondMesh.skeleton).toBe(sharedSkeleton)
    expect(sharedSkeleton.bones).toEqual([bone])
  })

  it.each([
    ['missing', false],
    ['non-Bone', true],
  ] as const)(
    'classifies a %s cloned skeleton mapping as an export-generation failure',
    async (_label, replaceBoneClone) => {
      const id = modelId(`model-invalid-${String(replaceBoneClone)}`)
      const root = new THREE.Group()
      const bone = new THREE.Bone()
      bone.name = 'MappedBone'
      const mesh = createSkinnedMesh('InvalidSkin')
      root.add(mesh)
      if (replaceBoneClone) {
        root.add(bone)
        bone.clone = (() =>
          new THREE.Group()) as unknown as typeof bone.clone
      }
      mesh.bind(
        new THREE.Skeleton([bone]),
        new THREE.Matrix4(),
      )
      const service = new GlbExportService(
        source([modelView(id, root)]),
        {
          exporterFactory: () => ({
            parseAsync: async () => new ArrayBuffer(8),
          }),
        },
      )

      await expect(
        service.export({
          scope: { kind: 'model', modelId: id },
          token,
        }),
      ).rejects.toEqual(
        expect.objectContaining({
          name: 'ExportGenerationError',
          code: 'EXPORT_GENERATION_FAILED',
          cause: expect.objectContaining({
            name: 'Error',
            message: expect.stringMatching(/bone|skeleton/iu),
          }),
        }),
      )
    },
  )

  it('preserves source UUIDs in an isolated clone without duplicate or cyclic mappings', () => {
    const root = new THREE.Group()
    const first = new THREE.Group()
    const second = new THREE.Group()
    root.add(first)
    first.add(second)
    const sourceObjects: THREE.Object3D[] = [root, first, second]
    const sourceUuids = sourceObjects.map((object) => object.uuid)

    const clone = cloneModelRootForExport(root)
    const cloneObjects = [
      clone,
      clone.children[0]!,
      clone.children[0]!.children[0]!,
    ]

    expect(cloneObjects.map((object) => object.uuid)).toEqual(sourceUuids)
    expect(new Set(cloneObjects).size).toBe(cloneObjects.length)
    expect(new Set(cloneObjects.map((object) => object.uuid)).size).toBe(
      cloneObjects.length,
    )
    expect(sourceObjects.map((object) => object.uuid)).toEqual(sourceUuids)
    expect(cloneObjects.every((object) => !sourceObjects.includes(object)))
      .toBe(true)
  })

  it('clones a non-skinned 10k-deep hierarchy without overflowing the stack', () => {
    const root = new THREE.Group()
    root.name = 'DeepRoot'
    let parent = root
    for (let index = 0; index < 10_000; index += 1) {
      const child = new THREE.Group()
      child.name = `Node-${index}`
      parent.children.push(child)
      child.parent = parent
      parent = child
    }

    let clone: THREE.Object3D | undefined
    expect(() => {
      clone = cloneModelRootForExport(root)
    }).not.toThrow()

    expect(clone).toBeDefined()
    let depth = 0
    let current = clone
    while (current?.children[0] !== undefined) {
      depth += 1
      current = current.children[0]
    }
    expect(depth).toBe(10_000)
  })

  it('uses the exact binary export options and classifies exporter failures', async () => {
    const id = modelId('model-1')
    const parseError = new Error('exporter failed')
    const parseAsync = vi.fn(async () => {
      throw parseError
    })
    const service = new GlbExportService(
      source([modelView(id, new THREE.Group())]),
      {
        exporterFactory: () => ({ parseAsync }),
      },
    )

    await expect(
      service.export({
        scope: { kind: 'model', modelId: id },
        token,
      }),
    ).rejects.toEqual(
      expect.objectContaining({
        name: 'ExportGenerationError',
        code: 'EXPORT_GENERATION_FAILED',
        cause: parseError,
      }),
    )
    expect(parseAsync).toHaveBeenCalledWith(
      expect.any(Array),
      {
        binary: true,
        onlyVisible: false,
        animations: [],
        includeCustomExtensions: false,
      },
    )
    expect(ExportGenerationError).toBeDefined()
  })
})
