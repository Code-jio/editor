import { createPinia, setActivePinia } from 'pinia'
import {
  BufferGeometry,
  Group,
  Material,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  Texture,
} from 'three'
import { beforeEach, describe, expect, it } from 'vitest'

import { useEditorStore } from '@/stores/editorStore'
import type {
  BatchId,
  LoadQueueItemDto,
  ModelId,
  ModelSummaryDto,
  ObjectUuid,
  QueueItemId,
  SceneTreeNodeDto,
  SelectedObjectDto,
  UserDataDraftWriteStamp,
} from '@/types/editor'
import type { UserDataValidationIssue } from '@/types/errors'
import { projectSceneTree } from '@/utils/sceneTree'
import type { ModelRecord } from '@/types/editor'

function asModelId(value: string): ModelId {
  return value as ModelId
}

function asObjectUuid(value: string): ObjectUuid {
  return value as ObjectUuid
}

function asQueueItemId(value: string): QueueItemId {
  return value as QueueItemId
}

function asBatchId(value: string): BatchId {
  return value as BatchId
}

function createSummary(
  modelId: string,
  options: {
    dirty?: boolean
    nodeCount?: number
    meshCount?: number
    triangleCount?: number
    pointCount?: number
  } = {},
): ModelSummaryDto {
  const contentRevision = options.dirty ? 2 : 1

  return {
    modelId: asModelId(modelId),
    sourceName: `${modelId}.glb`,
    byteLength: 1_024,
    format: 'glb',
    displayName: modelId,
    rootUuid: asObjectUuid(`root-${modelId}`),
    statistics: {
      nodeCount: options.nodeCount ?? 1,
      meshCount: options.meshCount ?? 0,
      triangleCount: options.triangleCount ?? 0,
      pointCount: options.pointCount ?? 0,
      materialCount: 1,
      textureCount: 2,
      animationCount: 3,
    },
    warningCount: 0,
    contentRevision,
    exportedRevision: 1,
    isDirty: contentRevision !== 1,
  }
}

function createSelection(modelId = 'model-a'): SelectedObjectDto {
  return {
    uuid: asObjectUuid(`object-${modelId}`),
    modelId: asModelId(modelId),
    name: 'Selected node',
    objectType: 'Mesh',
    hierarchyPath: 'Root / Selected node',
  }
}

function createQueueItem(
  status: LoadQueueItemDto['status'],
): LoadQueueItemDto {
  return {
    queueItemId: asQueueItemId(`queue-${status}`),
    batchId: asBatchId('batch-1'),
    bundleId: 'bundle-1' as LoadQueueItemDto['bundleId'],
    mainFileName: 'model.glb',
    mainFileSize: 1,
    format: 'glb',
    stableOrder: 0,
    attempt: 1,
    status,
    phase: status === 'loading' ? 'parsing' : 'waiting',
    progress: null,
    warnings: [],
    error: null,
  }
}

function containsThreeReference(value: unknown): boolean {
  const pending: unknown[] = [value]
  const visited = new Set<object>()

  while (pending.length > 0) {
    const current = pending.pop()

    if (
      current instanceof Object3D
      || current instanceof Material
      || current instanceof BufferGeometry
      || current instanceof Texture
    ) {
      return true
    }

    if (typeof current !== 'object' || current === null || visited.has(current)) {
      continue
    }

    visited.add(current)
    pending.push(...Object.values(current))
  }

  return false
}

function createSceneTreeNode(key: string, label: string): SceneTreeNodeDto {
  return {
    key,
    kind: 'object',
    label,
    objectType: 'Object3D',
    userDataKeyCount: 0,
    hasUserData: false,
    isModelRoot: false,
    isDirtyModel: false,
    searchableText: label.toLowerCase(),
    children: [],
  }
}

function createDeepSceneTree(depth: number): SceneTreeNodeDto[] {
  const root = createSceneTreeNode('node-0', 'Node 0')
  let parent = root

  for (let index = 1; index < depth; index += 1) {
    const child = createSceneTreeNode(`node-${index}`, `Node ${index}`)
    child.parentKey = parent.key
    parent.children.push(child)
    parent = child
  }

  return [root]
}

function getDeepestSceneTreeNode(
  nodes: readonly SceneTreeNodeDto[],
): SceneTreeNodeDto | undefined {
  let current = nodes[0]

  while (current?.children[0] !== undefined) {
    current = current.children[0]
  }

  return current
}

describe('editor DTO store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('uses the confirmed shell panel defaults', () => {
    const store = useEditorStore()

    expect(store.layout).toEqual({
      leftPanelWidth: 300,
      rightPanelWidth: 380,
      queueTrayOpen: false,
    })
  })

  it('allows history while loading or drafting, but blocks it while dragging or mutating', () => {
    const store = useEditorStore()
    store.historyState = { canUndo: true, canRedo: true }
    store.setQueuePhase('running')
    store.userDataDraftDirty = true
    expect(store.operationAvailability.canUndo).toBe(true)
    expect(store.operationAvailability.canRedo).toBe(true)
    store.isTransformDragging = true
    expect(store.operationAvailability.canUndo).toBe(false)
    store.isTransformDragging = false
    store.setOperationFlag('isReplayingHistory', true)
    expect(store.operationAvailability.canRedo).toBe(false)
    store.setOperationFlag('isReplayingHistory', false)
    store.setWorkspacePhase('exporting')
    expect(store.operationAvailability.canUndo).toBe(false)
  })

  it('aggregates model statistics and reports model dirty state', () => {
    const store = useEditorStore()
    store.setModels([
      createSummary('model-a', {
        dirty: true,
        nodeCount: 3,
        meshCount: 2,
        triangleCount: 12,
        pointCount: 123,
      }),
      createSummary('model-b', {
        nodeCount: 5,
        meshCount: 4,
        triangleCount: 20,
        pointCount: 456,
      }),
    ])
    store.setSelection(createSelection('model-a'))

    expect(store.hasModels).toBe(true)
    expect(store.hasDirtyModels).toBe(true)
    expect(store.selectedModelIsDirty).toBe(true)
    expect(store.aggregateStatistics).toEqual({
      nodeCount: 8,
      meshCount: 6,
      triangleCount: 32,
      pointCount: 579,
      materialCount: 2,
      textureCount: 4,
      animationCount: 6,
    })
  })

  it('keeps UUID and model selection synchronized and clears stale selection', () => {
    const store = useEditorStore()
    store.setModels([createSummary('model-a'), createSummary('model-b')])
    const selection = createSelection('model-b')

    store.setSelection(selection)

    expect(store.selectedUuid).toBe(selection.uuid)
    expect(store.selectedModelId).toBe(selection.modelId)
    expect(store.selectedObjectSummary).toEqual(selection)

    store.setModels([createSummary('model-a')])

    expect(store.selectedUuid).toBeNull()
    expect(store.selectedModelId).toBeNull()
    expect(store.selectedObjectSummary).toBeNull()
  })

  it('tracks transform mode and selected-part capabilities across selection and busy state', () => {
    const store = useEditorStore()

    expect(store.transformMode).toBe('translate')
    expect(store.selectedTransformable).toBe(false)
    expect(store.selectedTransformResettable).toBe(false)

    store.setModels([createSummary('model-a')])
    store.setSelection(createSelection())
    store.setTransformMode('rotate')
    store.setTransformSelectionState({
      transformable: true,
      resettable: false,
    })

    expect(store.transformMode).toBe('rotate')
    expect(store.operationAvailability.canTransformSelection).toBe(true)
    expect(store.operationAvailability.canResetSelectedTransform).toBe(false)

    store.setTransformSelectionState({
      transformable: true,
      resettable: true,
    })
    expect(store.operationAvailability.canResetSelectedTransform).toBe(true)

    store.setWorkspacePhase('exporting')
    expect(store.operationAvailability.canTransformSelection).toBe(false)
    expect(store.operationAvailability.canResetSelectedTransform).toBe(false)
    expect(store.operationAvailability.canUseViewport).toBe(false)

    store.clearSelection()
    expect(store.transformMode).toBe('rotate')
    expect(store.selectedTransformable).toBe(false)
    expect(store.selectedTransformResettable).toBe(false)
  })

  it('tracks structured and raw JSON draft state without discarding parse issues', () => {
    const store = useEditorStore()
    const parseIssue: UserDataValidationIssue = {
      path: '$',
      code: 'ROOT_NOT_OBJECT',
      severity: 'error',
      message: 'Expected an object.',
    }

    store.setDraftState({
      baseline: { owner: 'Ada' },
      draft: { owner: 'Grace' },
      jsonText: '{"owner":',
      editorMode: 'json',
      dirty: true,
      validationIssues: [parseIssue],
    })

    expect(store.userDataBaseline).toEqual({ owner: 'Ada' })
    expect(store.userDataDraft).toEqual({ owner: 'Grace' })
    expect(store.userDataJsonText).toBe('{"owner":')
    expect(store.userDataEditorMode).toBe('json')
    expect(store.validationIssues).toEqual([parseIssue])
    expect(store.hasDraftChanges).toBe(true)

    store.resetDraft()

    expect(store.userDataDraft).toBeNull()
    expect(store.userDataBaseline).toBeNull()
    expect(store.userDataJsonText).toBe('')
    expect(store.validationIssues).toEqual([])
    expect(store.hasDraftChanges).toBe(false)
  })

  it('advances the authority revision while local draft writes preserve it', () => {
    const store = useEditorStore()
    const revisions = [store.userDataDraftRevision]
    store.setModels([createSummary('model-a')])

    store.setSelection(createSelection())
    revisions.push(store.userDataDraftRevision)
    store.setDraftState({
      baseline: { owner: 'Ada' },
      draft: { owner: 'Grace' },
      jsonText: '{"owner":"Grace"}',
      editorMode: 'form',
      dirty: true,
      validationIssues: [],
    })
    revisions.push(store.userDataDraftRevision)
    const localStamp = (sequence: number): UserDataDraftWriteStamp => ({
      draftRevision: store.userDataDraftRevision,
      sequence,
      modelId: asModelId('model-a'),
      objectUuid: asObjectUuid('object-model-a'),
    })
    store.setLocalDraftState({
      baseline: { owner: 'Ada' },
      draft: { owner: 'Lin' },
      jsonText: '{"owner":"Lin"}',
      editorMode: 'form',
      dirty: true,
      validationIssues: [],
    }, localStamp(1))
    revisions.push(store.userDataDraftRevision)
    store.setLocalDraftState({
      baseline: { owner: 'Ada' },
      draft: { owner: 'Lin' },
      jsonText: '{"owner":"Lin"}',
      editorMode: 'json',
      dirty: true,
      validationIssues: [],
    }, localStamp(2))
    revisions.push(store.userDataDraftRevision)
    store.resetDraft()
    revisions.push(store.userDataDraftRevision)

    expect(revisions).toEqual([0, 1, 2, 2, 2, 3])
  })

  it('rejects stale, wrong-selection, and pre-authority local draft writes', () => {
    const store = useEditorStore()
    store.setModels([createSummary('model-a')])
    store.setSelection(createSelection())
    store.setDraftState({
      baseline: { owner: 'Ada' },
      draft: { owner: 'Ada' },
      jsonText: '{"owner":"Ada"}',
      editorMode: 'form',
      dirty: false,
      validationIssues: [],
    })
    const authorityRevision = store.userDataDraftRevision
    const stamp = (
      sequence: number,
      overrides: Partial<UserDataDraftWriteStamp> = {},
    ): UserDataDraftWriteStamp => ({
      draftRevision: authorityRevision,
      sequence,
      modelId: asModelId('model-a'),
      objectUuid: asObjectUuid('object-model-a'),
      ...overrides,
    })
    const localState = (owner: string) => ({
      baseline: { owner: 'Ada' },
      draft: { owner },
      jsonText: JSON.stringify({ owner }),
      editorMode: 'form' as const,
      dirty: true,
      validationIssues: [],
    })

    expect(store.setLocalDraftState(localState('Grace'), stamp(2))).toBe(true)
    expect(store.setLocalDraftState(localState('stale'), stamp(1))).toBe(false)
    expect(
      store.setLocalDraftState(
        localState('wrong object'),
        stamp(3, { objectUuid: asObjectUuid('object-b') }),
      ),
    ).toBe(false)
    expect(store.userDataDraft).toEqual({ owner: 'Grace' })
    expect(store.userDataDraftRevision).toBe(authorityRevision)

    store.setDraftState({
      ...localState('Authority'),
      baseline: { owner: 'Authority' },
      dirty: false,
    })
    expect(store.userDataDraftRevision).toBe(authorityRevision + 1)
    expect(store.setLocalDraftState(localState('late'), stamp(3))).toBe(false)
    expect(store.userDataDraft).toEqual({ owner: 'Authority' })
  })

  it('deep-clones baseline and draft JSON without retaining shared nested references', () => {
    const store = useEditorStore()
    const sharedNested = {
      entries: [
        {
          name: 'original',
          tags: ['first'],
        },
      ],
    }
    const baseline = { nested: sharedNested }
    const draft = { nested: sharedNested }

    store.setDraftState({
      baseline,
      draft,
      jsonText: '{"nested":{"entries":[{"name":"original"}]}}',
      editorMode: 'form',
      dirty: true,
      validationIssues: [],
    })

    sharedNested.entries[0]!.name = 'mutated outside'
    sharedNested.entries[0]!.tags.push('outside')

    expect(store.userDataBaseline).toEqual({
      nested: {
        entries: [
          {
            name: 'original',
            tags: ['first'],
          },
        ],
      },
    })
    expect(store.userDataDraft).toEqual(store.userDataBaseline)
    expect(store.userDataBaseline?.nested).not.toBe(
      store.userDataDraft?.nested,
    )
    expect(store.userDataBaseline?.nested).not.toBe(sharedNested)
  })

  it('deep-clones structured draft updates', () => {
    const store = useEditorStore()
    store.setModels([createSummary('model-a')])
    store.setSelection(createSelection())
    store.setDraftState({
      baseline: {},
      draft: {},
      jsonText: '{}',
      editorMode: 'form',
      dirty: false,
      validationIssues: [],
    })
    const structuredDraft = {
      nested: {
        values: ['before'],
      },
    }

    expect(
      store.setLocalDraftState({
        baseline: {},
        draft: structuredDraft,
        jsonText: JSON.stringify(structuredDraft),
        editorMode: 'form',
        dirty: true,
        validationIssues: [],
      }, {
        draftRevision: store.userDataDraftRevision,
        sequence: 1,
        modelId: asModelId('model-a'),
        objectUuid: asObjectUuid('object-model-a'),
      }),
    ).toBe(true)
    structuredDraft.nested.values[0] = 'after'

    expect(store.userDataDraft).toEqual({
      nested: {
        values: ['before'],
      },
    })
    expect(store.userDataDraft?.nested).not.toBe(structuredDraft.nested)
  })

  it('deep-clones a 5,000-level scene DTO tree without recursive stack growth', () => {
    const store = useEditorStore()
    const sourceTree = createDeepSceneTree(5_000)
    const sourceRoot = sourceTree[0]
    const sourceLeaf = getDeepestSceneTreeNode(sourceTree)
    sourceRoot!.sourceFormat = 'glb'
    sourceRoot!.sourceByteLength = 2_048
    sourceRoot!.modelStatistics = {
      nodeCount: 5_000,
      meshCount: 12,
      triangleCount: 25_000,
      pointCount: 0,
      materialCount: 4,
      textureCount: 3,
      animationCount: 1,
    }

    try {
      store.setSceneTree(sourceTree)
    } catch (error) {
      throw new Error('setSceneTree must handle 5,000 levels', {
        cause: error,
      })
    }

    sourceRoot!.label = 'mutated root'
    sourceLeaf!.label = 'mutated leaf'
    sourceRoot!.modelStatistics!.nodeCount = 1
    let storedLeaf: SceneTreeNodeDto | undefined

    try {
      storedLeaf = getDeepestSceneTreeNode(store.sceneTree)
    } catch (error) {
      throw new Error('stored scene tree must remain iteratively readable', {
        cause: error,
      })
    }

    expect(store.sceneTree[0]?.label).toBe('Node 0')
    expect(store.sceneTree[0]?.sourceByteLength).toBe(2_048)
    expect(store.sceneTree[0]?.modelStatistics?.nodeCount).toBe(5_000)
    expect(store.sceneTree[0]?.modelStatistics).not.toBe(
      sourceRoot!.modelStatistics,
    )
    expect(storedLeaf?.label).toBe('Node 4999')
    expect(store.sceneTree[0] !== sourceRoot).toBe(true)
    expect(storedLeaf !== sourceLeaf).toBe(true)
  })

  it('implements every workspace operation-availability matrix row', () => {
    const store = useEditorStore()

    expect(store.operationAvailability).toEqual({
      canUndo: false,
      canRedo: false,
      canAddBatch: true,
      canSelectLoadedModels: false,
      canApplyUserData: false,
      canExportAll: false,
      canExportSelected: false,
      canRemoveSelectedModel: false,
      canClearWorkspace: false,
      canRetryQueueItems: false,
      canRemoveQueueItems: false,
      canTransformSelection: false,
      canResetSelectedTransform: false,
      canUseViewport: true,
    })

    store.setModels([createSummary('model-a')])
    store.setSelection(createSelection())
    store.setDraftState({
      baseline: { state: 'old' },
      draft: { state: 'new' },
      jsonText: '{"state":"new"}',
      editorMode: 'form',
      dirty: true,
      validationIssues: [],
    })
    store.setQueueItems([createQueueItem('failed')])
    store.setQueuePhase('running')

    expect(store.operationAvailability).toEqual({
      canUndo: false,
      canRedo: false,
      canAddBatch: true,
      canSelectLoadedModels: true,
      canApplyUserData: true,
      canExportAll: false,
      canExportSelected: false,
      canRemoveSelectedModel: false,
      canClearWorkspace: true,
      canRetryQueueItems: true,
      canRemoveQueueItems: true,
      canTransformSelection: false,
      canResetSelectedTransform: false,
      canUseViewport: true,
    })

    store.setQueuePhase('idle')

    expect(store.operationAvailability).toEqual({
      canUndo: false,
      canRedo: false,
      canAddBatch: true,
      canSelectLoadedModels: true,
      canApplyUserData: true,
      canExportAll: true,
      canExportSelected: true,
      canRemoveSelectedModel: true,
      canClearWorkspace: true,
      canRetryQueueItems: true,
      canRemoveQueueItems: true,
      canTransformSelection: false,
      canResetSelectedTransform: false,
      canUseViewport: true,
    })

    store.setWorkspacePhase('exporting')

    expect(store.operationAvailability).toEqual({
      canUndo: false,
      canRedo: false,
      canAddBatch: false,
      canSelectLoadedModels: true,
      canApplyUserData: false,
      canExportAll: false,
      canExportSelected: false,
      canRemoveSelectedModel: false,
      canClearWorkspace: false,
      canRetryQueueItems: false,
      canRemoveQueueItems: false,
      canTransformSelection: false,
      canResetSelectedTransform: false,
      canUseViewport: false,
    })
  })

  it.each([
    { status: 'queued', canRetry: false, canRemove: true },
    { status: 'loading', canRetry: false, canRemove: false },
    { status: 'succeeded', canRetry: false, canRemove: false },
    { status: 'failed', canRetry: true, canRemove: true },
    { status: 'cancelled', canRetry: false, canRemove: true },
  ] satisfies ReadonlyArray<{
    status: LoadQueueItemDto['status']
    canRetry: boolean
    canRemove: boolean
  }>)(
    'exposes retry=$canRetry and remove=$canRemove for $status queue items',
    ({ status, canRetry, canRemove }) => {
      const store = useEditorStore()

      store.setQueueItems([createQueueItem(status)])

      expect(store.operationAvailability.canRetryQueueItems).toBe(canRetry)
      expect(store.operationAvailability.canRemoveQueueItems).toBe(canRemove)
    },
  )

  it('enforces loading/export/remove and export/apply mutual exclusion while loading can clear', () => {
    const store = useEditorStore()
    store.setModels([createSummary('model-a')])
    store.setSelection(createSelection())
    store.setDraftState({
      baseline: {},
      draft: { changed: true },
      jsonText: '{"changed":true}',
      editorMode: 'form',
      dirty: true,
      validationIssues: [],
    })

    store.setQueuePhase('running')
    expect(store.canExportAll).toBe(false)
    expect(store.canExportSelected).toBe(false)
    expect(store.canRemoveSelectedModel).toBe(false)
    expect(store.operationAvailability.canApplyUserData).toBe(true)
    expect(store.canClearWorkspace).toBe(true)

    store.setQueuePhase('idle')
    store.setOperationFlag('isApplyingDraft', true)
    expect(store.canExportAll).toBe(false)
    expect(store.canRemoveSelectedModel).toBe(false)
    expect(store.canClearWorkspace).toBe(false)

    store.setOperationFlag('isApplyingDraft', false)
    store.setOperationFlag('isRemovingModel', true)
    expect(store.operationAvailability.canAddBatch).toBe(false)
    expect(store.operationAvailability.canApplyUserData).toBe(false)
    expect(store.canExportAll).toBe(false)

    store.setOperationFlag('isRemovingModel', false)
    store.setOperationFlag('isClearingWorkspace', true)
    expect(store.operationAvailability.canAddBatch).toBe(false)
    expect(store.operationAvailability.canSelectLoadedModels).toBe(false)
    expect(store.canClearWorkspace).toBe(false)
  })

  it('requires a valid scope, selection, and draft before enabling scoped operations', () => {
    const store = useEditorStore()
    store.setModels([createSummary('model-a')])

    expect(store.canExportAll).toBe(true)
    expect(store.canExportSelected).toBe(false)
    expect(store.canRemoveSelectedModel).toBe(false)
    expect(store.operationAvailability.canApplyUserData).toBe(false)

    store.setSelection(createSelection())
    store.setDraftState({
      baseline: {},
      draft: {},
      jsonText: '{}',
      editorMode: 'json',
      dirty: true,
      validationIssues: [
        {
          path: '$.bad',
          code: 'UNSUPPORTED_TYPE',
          severity: 'error',
          message: 'Unsupported value.',
        },
      ],
    })

    expect(store.canExportSelected).toBe(true)
    expect(store.canRemoveSelectedModel).toBe(true)
    expect(store.operationAvailability.canApplyUserData).toBe(false)
  })

  it('keeps queue, feedback, operation flags, and layout as DTO-only state', () => {
    const store = useEditorStore()

    store.setQueueItems([
      createQueueItem('queued'),
      createQueueItem('cancelled'),
    ])
    store.addFeedback({
      id: 'feedback-1',
      level: 'warning',
      title: 'Queue paused',
      persistent: false,
    })
    store.setOperationFlag('isClearingWorkspace', true)
    store.updateLayout({
      leftPanelWidth: 360,
      queueTrayOpen: true,
    })

    expect(store.queueItems).toHaveLength(2)
    expect(store.feedback).toHaveLength(1)
    expect(store.operationFlags.isClearingWorkspace).toBe(true)
    expect(store.layout).toEqual({
      leftPanelWidth: 360,
      rightPanelWidth: 380,
      queueTrayOpen: true,
    })
  })

  it('never stores Object3D, Material, Geometry, Texture, or Engine records', () => {
    const store = useEditorStore()
    const root = new Group()
    root.name = 'Root'
    const material = new MeshBasicMaterial()
    const geometry = new BufferGeometry()
    const texture = new Texture()
    material.map = texture
    root.add(new Mesh(geometry, material))

    const engineRecord: ModelRecord = {
      modelId: asModelId('model-a'),
      instanceOrdinal: 1,
      source: {
        batchId: asBatchId('batch-a'),
        fileName: 'model-a.glb',
        virtualPath: 'model-a.glb',
        format: 'glb',
        byteLength: 1,
      },
      root,
      animations: [],
      statistics: {
        nodeCount: 2,
        meshCount: 1,
        triangleCount: 0,
        pointCount: 0,
        materialCount: 1,
        textureCount: 1,
        animationCount: 0,
      },
      warnings: [],
      resourceLease: {
        release() {
          // Store projection must not retain this Engine-owned lease.
        },
      },
      contentRevision: 1,
      exportedRevision: 1,
    }

    store.setModels([createSummary('model-a')])
    store.setSceneTree(projectSceneTree([engineRecord]).nodes)

    expect(containsThreeReference(store.$state)).toBe(false)
    expect(() => JSON.stringify(store.$state)).not.toThrow()
  })
})
