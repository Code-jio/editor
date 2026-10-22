import { createPinia } from 'pinia'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { reactive } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

enableAutoUnmount(afterEach)

vi.mock('@/editor/createEditorSession', () => {
  return {
    createEditorSession: vi.fn(),
  }
})

import App from '@/App.vue'
import EditorShell from '@/components/editor/EditorShell.vue'
import EditorToolbar from '@/components/editor/EditorToolbar.vue'
import ModelLoadQueuePanel from '@/components/editor/ModelLoadQueuePanel.vue'
import ModelViewport from '@/components/editor/ModelViewport.vue'
import SceneTreePanel from '@/components/editor/SceneTreePanel.vue'
import UserDataInspector from '@/components/editor/UserDataInspector.vue'
import {
  createEditorSession,
  type EditorSession,
} from '@/editor/createEditorSession'
import type {
  BatchId,
  LoadQueueItemDto,
  ModelId,
  ObjectUuid,
  QueueItemId,
  ResourceBundleId,
  UserDataDraftWriteStamp,
} from '@/types/editor'

function createSessionDouble(): EditorSession {
  const modelId = 'model-1' as ModelId
  const objectUuid = 'object-1' as ObjectUuid
  const store = reactive({
    workspaceGeneration: 0,
    workspacePhase: 'ready' as const,
    queuePhase: 'idle' as const,
    models: [
      {
        modelId,
        sourceName: 'machine.glb',
        byteLength: 2_048,
        format: 'glb' as const,
        displayName: 'Machine',
        rootUuid: objectUuid,
        statistics: {
          nodeCount: 2,
          meshCount: 1,
          triangleCount: 12,
          pointCount: 0,
          materialCount: 1,
          textureCount: 0,
          animationCount: 0,
        },
        warningCount: 0,
        contentRevision: 0,
        exportedRevision: 0,
        isDirty: false,
      },
    ],
    sceneTree: [],
    queueItems: [],
    selectedUuid: objectUuid,
    selectedModelId: modelId,
    selectedObjectSummary: {
      uuid: objectUuid,
      modelId,
      name: 'Machine',
      objectType: 'Group',
      hierarchyPath: 'Machine',
    },
    transformMode: 'translate' as const,
    selectedTransformable: true,
    selectedTransformResettable: true,
    userDataDraft: { owner: 'assembly' },
    userDataBaseline: { owner: 'assembly' },
    userDataJsonText: '{\n  "owner": "assembly"\n}',
    userDataEditorMode: 'form' as 'form' | 'json',
    userDataDraftDirty: false,
    userDataDraftRevision: 4,
    validationIssues: [],
    operationFlags: {
      isApplyingDraft: false,
      isRemovingModel: false,
      isClearingWorkspace: false,
    },
    feedback: [],
    layout: {
      leftPanelWidth: 300,
      rightPanelWidth: 380,
      queueTrayOpen: false,
    },
    hasModels: true,
    aggregateStatistics: {
      nodeCount: 2,
      meshCount: 1,
      triangleCount: 12,
      pointCount: 0,
      materialCount: 1,
      textureCount: 0,
      animationCount: 0,
    },
    operationAvailability: {
      canUndo: true,
      canRedo: true,
      canAddBatch: true,
      canSelectLoadedModels: true,
      canApplyUserData: false,
      canExportAll: true,
      canExportSelected: true,
      canRemoveSelectedModel: true,
      canClearWorkspace: true,
      canRetryQueueItems: false,
      canRemoveQueueItems: false,
      canTransformSelection: true,
      canResetSelectedTransform: true,
      canUseViewport: true,
    },
    updateLayout: vi.fn(),
    dismissFeedback: vi.fn(),
    addFeedback: vi.fn(),
  })

  return {
    store,
    mountViewport: vi.fn(),
    unmountViewport: vi.fn(),
    resizeViewport: vi.fn(),
    setTransformInteractionEnabled: vi.fn(),
    requestViewportSelection: vi.fn(async () => true),
    appendFiles: vi.fn(),
    requestSelection: vi.fn(async () => true),
    updateStructuredUserDataDraft: vi.fn(() => true),
    updateJsonUserDataDraft: vi.fn(() => true),
    updateInvalidUserDataDraft: vi.fn(() => true),
    requestEditorMode: vi.fn(async () => true),
    applyUserDataDraft: vi.fn(async () => true),
    discardUserDataDraft: vi.fn(),
    undo: vi.fn(async () => true),
    redo: vi.fn(async () => true),
    exportAll: vi.fn(async () => undefined),
    exportSelectedModel: vi.fn(async () => undefined),
    exportModel: vi.fn(async () => undefined),
    removeSelectedModel: vi.fn(async () => undefined),
    clearWorkspace: vi.fn(async () => undefined),
    retryQueueItem: vi.fn(),
    removeQueueItem: vi.fn(),
    frameAll: vi.fn(),
    frameSelectedModel: vi.fn(),
    setTransformMode: vi.fn(),
    resetSelectedTransform: vi.fn(() => true),
    dispose: vi.fn(),
  } as unknown as EditorSession
}

describe('Editor app assembly', () => {
  let session: EditorSession

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    })
    session = createSessionDouble()
    vi.mocked(createEditorSession).mockReturnValue(session)
  })

  afterEach(() => {
    vi.clearAllMocks()
    vi.unstubAllGlobals()
  })

  function mountApp() {
    return mount(App, {
      global: {
        plugins: [createPinia()],
        stubs: {
          teleport: true,
        },
      },
    })
  }

  it('creates one session, renders every workbench region, and disposes ownership', () => {
    const wrapper = mountApp()

    expect(createEditorSession).toHaveBeenCalledTimes(1)
    expect(createEditorSession).toHaveBeenCalledWith(
      expect.objectContaining({
        confirmation: expect.objectContaining({
          resolveDraft: expect.any(Function),
        }),
        pinia: expect.any(Object),
      }),
    )
    expect(wrapper.findComponent(EditorShell).exists()).toBe(true)
    expect(wrapper.findComponent(EditorToolbar).exists()).toBe(true)
    expect(wrapper.findComponent(SceneTreePanel).exists()).toBe(true)
    expect(wrapper.findComponent(UserDataInspector).exists()).toBe(true)
    expect(wrapper.findComponent(ModelLoadQueuePanel).exists()).toBe(true)
    expect(wrapper.findComponent(ModelViewport).props('showEmptyState')).toBe(
      false,
    )

    wrapper.unmount()
    expect(session.dispose).toHaveBeenCalledTimes(1)
  })

  it('routes toolbar and keyboard history and removes the window listener on unmount', async () => {
    const wrapper = mountApp()
    await wrapper.get('button[name="undo"]').trigger('click')
    await wrapper.get('button[name="redo"]').trigger('click')
    const shortcut = (): void => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, cancelable: true }))
    }
    shortcut()
    expect(session.undo).toHaveBeenCalledTimes(2)
    expect(session.redo).toHaveBeenCalledOnce()
    wrapper.unmount()
    shortcut()
    expect(session.undo).toHaveBeenCalledTimes(2)
  })

  it('keeps a viewport initialization failure above the empty intake overlay', async () => {
    vi.mocked(session.mountViewport).mockImplementation(() => {
      throw new Error('WebGL context unavailable')
    })
    const wrapper = mountApp()
    session.store.queueItems = [loadingItem()]
    await wrapper.vm.$nextTick()

    expect(wrapper.get('.model-viewport__message--error').text()).toContain(
      '三维视口无法初始化',
    )
    expect(wrapper.find('[data-testid="drop-overlay"]').exists()).toBe(false)
    expect(wrapper.find('.model-loading-overlay').exists()).toBe(false)
  })

  function loadingItem(overrides: Partial<LoadQueueItemDto> = {}): LoadQueueItemDto {
    return {
      queueItemId: 'queue-1' as QueueItemId,
      batchId: 'batch-1' as BatchId,
      bundleId: 'bundle-1' as ResourceBundleId,
      mainFileName: 'building.glb', mainFileSize: 1024, format: 'glb',
      stableOrder: 0, attempt: 1, status: 'loading', phase: 'parsing',
      progress: null, warnings: [], error: null, ...overrides,
    }
  }

  it('masks canvas interaction during loading while keeping append and clear reachable', async () => {
    const wrapper = mountApp()
    session.store.queueItems = [loadingItem()]
    await wrapper.vm.$nextTick()
    expect(wrapper.get('.model-loading-overlay__file').text()).toBe('building.glb')
    expect(wrapper.get('.model-viewport').attributes('inert')).toBeDefined()
    expect(wrapper.findComponent(ModelViewport).props('disabled')).toBe(true)
    expect(wrapper.find('[data-testid="drop-overlay"]').exists()).toBe(false)
    expect(wrapper.findComponent(EditorToolbar).props('availability').canAddBatch).toBe(true)
    await wrapper.get('button[name="clear-workspace"]').trigger('click')
    expect(session.clearWorkspace).toHaveBeenCalledOnce()

    session.store.queueItems = [loadingItem({ status: 'succeeded', phase: 'finished', progress: 1 })]
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.model-loading-overlay').exists()).toBe(false)
    expect(wrapper.get('.model-viewport').attributes('inert')).toBeUndefined()
    expect(session.setTransformInteractionEnabled).toHaveBeenLastCalledWith(true)
  })

  it('immediately dismisses a cleared generation even while its aborted parser is settling', async () => {
    const wrapper = mountApp()
    session.store.queueItems = [loadingItem()]
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.model-loading-overlay').exists()).toBe(true)
    session.store.workspaceGeneration += 1
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.model-loading-overlay').exists()).toBe(false)
    session.store.queueItems = [loadingItem({ progress: 0.9 })]
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.model-loading-overlay').exists()).toBe(false)
    session.store.queueItems = [loadingItem({ attempt: 2 })]
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.model-loading-overlay').exists()).toBe(true)
  })

  it('routes shell, toolbar, tree, queue, and inspector intentions to the session', async () => {
    const wrapper = mountApp()
    const file = new File(['glb'], 'machine.glb')
    const toolbar = wrapper.findComponent(EditorToolbar)
    const shell = wrapper.findComponent(EditorShell)
    const tree = wrapper.findComponent(SceneTreePanel)
    const queue = wrapper.findComponent(ModelLoadQueuePanel)
    const inspector = wrapper.findComponent(UserDataInspector)
    const modelId = session.store.selectedModelId!
    const objectUuid = session.store.selectedUuid!
    const stamp: UserDataDraftWriteStamp = {
      draftRevision: session.store.userDataDraftRevision,
      sequence: 1,
      modelId,
      objectUuid,
    }

    shell.vm.$emit('add-files', [file])
    shell.vm.$emit('update:layout', {
      leftPanelWidth: 320,
      rightPanelWidth: 400,
      queueTrayOpen: true,
    })
    toolbar.vm.$emit('export-all')
    toolbar.vm.$emit('export-selected')
    toolbar.vm.$emit('remove-selected-model')
    toolbar.vm.$emit('clear-workspace')
    toolbar.vm.$emit('fit-view')
    toolbar.vm.$emit('focus-selection')
    toolbar.vm.$emit('transform-mode', 'rotate')
    toolbar.vm.$emit('reset-selected-transform')
    tree.vm.$emit('request-select', objectUuid)
    tree.vm.$emit('export-model', modelId)
    queue.vm.$emit('retry', 'queue-1')
    queue.vm.$emit('remove', 'queue-1')

    inspector.vm.$emit('update:draft', { owner: 'form' }, stamp)
    inspector.vm.$emit('update:json-text', '{"owner":"form"}', stamp)
    inspector.vm.$emit('invalid-edit', [
      {
        path: '$.owner',
        code: 'UNSUPPORTED_TYPE',
        severity: 'error',
        message: 'Invalid owner.',
      },
    ], {
      ...stamp,
      sequence: 2,
    })
    expect(session.updateStructuredUserDataDraft).toHaveBeenCalledTimes(1)
    expect(session.updateJsonUserDataDraft).not.toHaveBeenCalled()
    expect(session.updateInvalidUserDataDraft).toHaveBeenCalledTimes(1)

    session.store.userDataEditorMode = 'json'
    inspector.vm.$emit('update:json-text', '{"owner":"json"}', {
      ...stamp,
      sequence: 2,
    })
    inspector.vm.$emit('update:draft', { owner: 'json' }, {
      ...stamp,
      sequence: 2,
    })
    inspector.vm.$emit('invalid-edit', [
      {
        path: '$',
        code: 'UNSUPPORTED_TYPE',
        severity: 'error',
        message: 'Invalid JSON.',
      },
    ], {
      ...stamp,
      sequence: 3,
    })
    inspector.vm.$emit('request-mode', 'form')
    inspector.vm.$emit('apply')
    inspector.vm.$emit('cancel')

    expect(session.appendFiles).toHaveBeenCalledWith([file])
    expect(session.store.updateLayout).toHaveBeenCalled()
    expect(session.exportAll).toHaveBeenCalledTimes(1)
    expect(session.exportSelectedModel).toHaveBeenCalledTimes(1)
    expect(session.removeSelectedModel).toHaveBeenCalledTimes(1)
    expect(session.clearWorkspace).toHaveBeenCalledTimes(1)
    expect(session.frameAll).toHaveBeenCalledTimes(1)
    expect(session.frameSelectedModel).toHaveBeenCalledTimes(1)
    expect(session.setTransformMode).toHaveBeenCalledWith('rotate')
    expect(session.resetSelectedTransform).toHaveBeenCalledTimes(1)
    expect(session.requestSelection).toHaveBeenCalledWith(objectUuid)
    expect(session.exportModel).toHaveBeenCalledWith(modelId)
    expect(session.retryQueueItem).toHaveBeenCalledWith('queue-1', undefined)
    expect(session.removeQueueItem).toHaveBeenCalledWith('queue-1')
    expect(session.updateJsonUserDataDraft).toHaveBeenCalledTimes(1)
    expect(session.updateStructuredUserDataDraft).toHaveBeenCalledTimes(1)
    expect(session.updateInvalidUserDataDraft).toHaveBeenCalledTimes(1)
    expect(session.requestEditorMode).toHaveBeenCalledWith('form')
    expect(session.applyUserDataDraft).toHaveBeenCalledTimes(1)
    expect(session.discardUserDataDraft).toHaveBeenCalledTimes(1)
  })

  it('disables viewport drops and metadata editing during versioned operations', async () => {
    const wrapper = mountApp()

    session.store.workspacePhase = 'exporting'
    await wrapper.vm.$nextTick()

    session.store.operationAvailability.canUseViewport = false
    await wrapper.vm.$nextTick()

    expect(wrapper.findComponent(ModelViewport).props('disabled')).toBe(true)
    expect(wrapper.findComponent(ModelViewport).props('dropDisabled')).toBe(
      true,
    )
    expect(wrapper.findComponent(UserDataInspector).props('disabled')).toBe(
      true,
    )
    expect(session.setTransformInteractionEnabled).toHaveBeenLastCalledWith(
      false,
    )
  })
})
