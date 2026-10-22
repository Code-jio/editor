import {
  Group,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  SphereGeometry,
} from 'three'
import { describe, expect, it, vi } from 'vitest'

import {
  SCENE_TREE_ROOT_KEY,
  projectSceneTree,
  searchSceneTree,
} from '@/utils/sceneTree'
import type {
  BatchId,
  ModelId,
  ModelView,
} from '@/types/editor'

function asModelId(value: string): ModelId {
  return value as ModelId
}

function asBatchId(value: string): BatchId {
  return value as BatchId
}

function createModel(
  modelId: string,
  root: Object3D,
  options: {
    sourceName?: string
    virtualPath?: string
    instanceOrdinal?: number
    contentRevision?: number
    exportedRevision?: number
  } = {},
): ModelView {
  const sourceName = options.sourceName ?? `${modelId}.glb`

  return {
    modelId: asModelId(modelId),
    instanceOrdinal: options.instanceOrdinal ?? 1,
    source: {
      batchId: asBatchId(`batch-${modelId}`),
      fileName: sourceName,
      virtualPath: options.virtualPath ?? sourceName,
      format: 'glb',
      byteLength: 1,
    },
    root,
    animations: [],
    statistics: {
      nodeCount: 1,
      meshCount: root instanceof Mesh ? 1 : 0,
      triangleCount: 0,
      pointCount: 0,
      materialCount: 0,
      textureCount: 0,
      animationCount: 0,
    },
    warnings: [],
    contentRevision: options.contentRevision ?? 0,
    exportedRevision: options.exportedRevision ?? 0,
  }
}

function createFlatModelWithNodeCount(nodeCount: number): ModelView {
  const root = new Group()
  root.name = `Model ${nodeCount}`

  for (let index = 1; index < nodeCount; index += 1) {
    const child = new Object3D()
    child.name = `Node ${index}`
    root.add(child)
  }

  return createModel(`model-${nodeCount}`, root)
}

describe('scene-tree projection', () => {
  it('labels unnamed unit-conversion parents with the source file without changing animation names', () => {
    const root = new Group()
    const part = new Group()
    part.name = 'Animated part'
    root.add(part)
    const model = createModel('converted', root, { sourceName: 'assembly.fbx' })
    model.source.units = { sourceUnit: 'cm', metersPerUnit: 0.01, workspaceUnit: 'm', origin: 'file' }
    const projection = projectSceneTree([model])
    expect(projection.nodes[0]!.children[0]!.label).toBe('assembly.fbx')
    expect(projection.nodes[0]!.children[0]!.children[0]!.label).toBe('Animated part')
    expect(root.name).toBe('')
  })

  it('creates one stable virtual root and uses object UUIDs for every real key', () => {
    const firstRoot = new Group()
    firstRoot.name = 'First'
    const firstChild = new Object3D()
    firstChild.name = 'Child'
    firstRoot.add(firstChild)

    const secondRoot = new Group()
    secondRoot.name = 'Second'

    const projection = projectSceneTree([
      createModel('first', firstRoot),
      createModel('second', secondRoot),
    ])

    expect(projection.nodes).toHaveLength(1)
    expect(projection.nodes[0]).toMatchObject({
      key: SCENE_TREE_ROOT_KEY,
      kind: 'virtual-root',
      isModelRoot: false,
    })
    expect(projection.nodes[0]?.children.map((node) => node.key)).toEqual([
      firstRoot.uuid,
      secondRoot.uuid,
    ])
    expect(projection.nodes[0]?.children[0]?.children[0]).toMatchObject({
      key: firstChild.uuid,
      objectUuid: firstChild.uuid,
      parentKey: firstRoot.uuid,
    })
    expect(projection.objectNodeCount).toBe(3)
  })

  it('uses a readable unnamed label without mutating Object3D.name', () => {
    const unnamedMesh = new Mesh(
      new SphereGeometry(1),
      new MeshBasicMaterial(),
    )
    const originalName = unnamedMesh.name

    const projection = projectSceneTree([
      createModel('unnamed', unnamedMesh),
    ])
    const node = projection.nodes[0]?.children[0]

    expect(node?.label).toBe('<未命名 Mesh>')
    expect(node?.objectType).toBe('Mesh')
    expect(unnamedMesh.name).toBe(originalName)
  })

  it('uses Engine instance ordinals to distinguish same-source, same-name roots', () => {
    const firstRoot = new Group()
    firstRoot.name = 'Vehicle'
    const secondRoot = new Group()
    secondRoot.name = 'Vehicle'

    const projection = projectSceneTree([
      createModel('vehicle-1', firstRoot, {
        sourceName: 'vehicle.glb',
        virtualPath: 'models/vehicle.glb',
        instanceOrdinal: 3,
      }),
      createModel('vehicle-2', secondRoot, {
        sourceName: 'vehicle.glb',
        virtualPath: 'models/vehicle.glb',
        instanceOrdinal: 7,
      }),
    ])

    expect(
      projection.nodes[0]?.children.map((node) => node.label),
    ).toEqual(['Vehicle (3)', 'Vehicle (7)'])
    expect(firstRoot.name).toBe('Vehicle')
    expect(secondRoot.name).toBe('Vehicle')
  })

  it('suffixes matching display names across sources but not different names from one source', () => {
    const sameNameFirst = new Group()
    sameNameFirst.name = 'Vehicle'
    const sameNameSecond = new Group()
    sameNameSecond.name = 'Vehicle'
    const differentName = new Group()
    differentName.name = 'Wheel'

    const projection = projectSceneTree([
      createModel('one', sameNameFirst, {
        virtualPath: 'a/vehicle.glb',
        instanceOrdinal: 1,
      }),
      createModel('two', sameNameSecond, {
        virtualPath: 'b/vehicle.glb',
        instanceOrdinal: 2,
      }),
      createModel('three', differentName, {
        virtualPath: 'a/vehicle.glb',
        instanceOrdinal: 3,
      }),
    ])

    expect(
      projection.nodes[0]?.children.map((node) => node.label),
    ).toEqual(['Vehicle (1)', 'Vehicle (2)', 'Wheel'])
  })

  it('projects source ownership, metadata key count, searchable keys, and model dirty state', () => {
    const root = new Group()
    root.name = 'Ship'
    const child = new Object3D()
    child.name = 'Cockpit'
    child.userData = {
      author: 'Ada',
      semanticRole: 'controls',
    }
    root.add(child)

    const projection = projectSceneTree([
      createModel('ship', root, {
        sourceName: 'ship.glb',
        contentRevision: 4,
        exportedRevision: 2,
      }),
    ])
    const modelRoot = projection.nodes[0]?.children[0]
    const childNode = modelRoot?.children[0]

    expect(modelRoot).toMatchObject({
      sourceName: 'ship.glb',
      isDirtyModel: true,
      isModelRoot: true,
    })
    expect(childNode).toMatchObject({
      modelId: asModelId('ship'),
      sourceName: 'ship.glb',
      objectType: 'Object3D',
      userDataKeyCount: 2,
      hasUserData: true,
      isDirtyModel: true,
      isModelRoot: false,
    })
    expect(childNode?.searchableText).toContain('cockpit')
    expect(childNode?.searchableText).toContain('object3d')
    expect(childNode?.searchableText).toContain('author')
    expect(childNode?.searchableText).toContain('semanticrole')
  })

  it('projects root-only source format, size, and model statistics for inspection', () => {
    const root = new Group()
    root.name = 'Factory'
    const child = new Object3D()
    root.add(child)
    const model = createModel('factory-details', root)
    model.source.format = 'obj'
    model.source.byteLength = 1_536
    model.statistics = {
      nodeCount: 12,
      meshCount: 6,
      triangleCount: 45_678,
      pointCount: 0,
      materialCount: 4,
      textureCount: 3,
      animationCount: 0,
    }

    const projection = projectSceneTree([model])
    const modelRoot = projection.nodes[0]?.children[0]
    const childNode = modelRoot?.children[0]

    expect(modelRoot).toMatchObject({
      sourceFormat: 'obj',
      sourceByteLength: 1_536,
      modelStatistics: model.statistics,
    })
    expect(childNode).not.toHaveProperty('sourceFormat')
    expect(childNode).not.toHaveProperty('sourceByteLength')
    expect(childNode).not.toHaveProperty('modelStatistics')
  })

  it('returns direct matches plus all ancestors needed to reveal them', () => {
    const root = new Group()
    root.name = 'Factory'
    const assembly = new Group()
    assembly.name = 'Assembly'
    const bolt = new Object3D()
    bolt.name = 'Bolt'
    bolt.userData = { inspectionCode: 'A-1' }
    assembly.add(bolt)
    root.add(assembly)

    const projection = projectSceneTree([createModel('factory', root)])
    const result = searchSceneTree(projection.nodes, 'inspectionCode')

    expect([...result.matchedKeys]).toEqual([bolt.uuid])
    expect(result.visibleKeys).toEqual(
      new Set([
        SCENE_TREE_ROOT_KEY,
        root.uuid,
        assembly.uuid,
        bolt.uuid,
      ]),
    )
    expect(result.expandedKeys).toEqual(
      new Set([
        SCENE_TREE_ROOT_KEY,
        root.uuid,
        assembly.uuid,
      ]),
    )
  })

  it('keeps all-match deep-tree search ancestor work linear', () => {
    const nodeCount = 512
    const root = new Group()
    root.name = 'Match'
    let parent: Object3D = root

    for (let index = 1; index < nodeCount; index += 1) {
      const child = new Object3D()
      child.name = `Match ${index}`
      parent.add(child)
      parent = child
    }

    const projection = projectSceneTree([createModel('linear', root)])
    const mapGetSpy = vi.spyOn(Map.prototype, 'get')
    const metrics = (() => {
      try {
        const result = searchSceneTree(projection.nodes, 'match')
        return {
          matchedCount: result.matchedKeys.size,
          visibleCount: result.visibleKeys.size,
          expandedCount: result.expandedKeys.size,
          mapGetCount: mapGetSpy.mock.calls.length,
        }
      } finally {
        mapGetSpy.mockRestore()
      }
    })()

    expect(metrics.matchedCount).toBe(nodeCount)
    expect(metrics.visibleCount).toBe(nodeCount + 1)
    expect(metrics.expandedCount).toBe(nodeCount)
    expect(metrics.mapGetCount).toBeLessThanOrEqual(nodeCount * 3)
  })

  it('normalizes duplicate labels and search text independently of a Turkish default locale', () => {
    const latinUpperI = new Group()
    latinUpperI.name = 'I'
    const dotlessLowerI = new Group()
    dotlessLowerI.name = 'ı'
    const searchableRoot = new Group()
    searchableRoot.name = 'INDIGO'
    const originalToLocaleLowerCase = String.prototype.toLocaleLowerCase
    const localeSpy = vi
      .spyOn(String.prototype, 'toLocaleLowerCase')
      .mockImplementation(function (
        this: string,
        locales?: Intl.LocalesArgument,
      ): string {
        return originalToLocaleLowerCase.call(this, locales ?? 'tr')
      })
    const normalizedResult = (() => {
      try {
        const projection = projectSceneTree([
          createModel('latin-i', latinUpperI, { instanceOrdinal: 1 }),
          createModel('dotless-i', dotlessLowerI, { instanceOrdinal: 2 }),
          createModel('searchable', searchableRoot),
        ])
        return {
          labels:
            projection.nodes[0]?.children.map((node) => node.label) ?? [],
          searchableText:
            projection.nodes[0]?.children[2]?.searchableText ?? '',
          matchedKeys:
            searchSceneTree(projection.nodes, 'indigo').matchedKeys,
        }
      } finally {
        localeSpy.mockRestore()
      }
    })()

    expect(normalizedResult.labels).toEqual(['I', 'ı', 'INDIGO'])
    expect(normalizedResult.searchableText).toContain('indigo')
    expect(normalizedResult.matchedKeys).toEqual(
      new Set([searchableRoot.uuid]),
    )
  })

  it('uses the regular tree below the 3,000-object boundary', () => {
    const projection = projectSceneTree([
      createFlatModelWithNodeCount(2_999),
    ])

    expect(projection.objectNodeCount).toBe(2_999)
    expect(projection.treeComponent).toBe('tree')
  })

  it('uses tree-v2 at the 3,000-object boundary', () => {
    const projection = projectSceneTree([
      createFlatModelWithNodeCount(3_000),
    ])

    expect(projection.objectNodeCount).toBe(3_000)
    expect(projection.treeComponent).toBe('tree-v2')
  })

  it('projects a deeply nested scene without depending on the JavaScript call stack', () => {
    const root = new Group()
    root.name = 'Deep root'
    let parent: Object3D = root

    for (let index = 1; index < 5_000; index += 1) {
      const child = new Object3D()
      child.name = `Depth ${index}`
      parent.add(child)
      parent = child
    }

    const projection = projectSceneTree([createModel('deep', root)])

    expect(projection.objectNodeCount).toBe(5_000)
    expect(projection.treeComponent).toBe('tree-v2')
  })
})
