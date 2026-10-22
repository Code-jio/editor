<script setup lang="ts">
import { getActivePinia } from 'pinia'
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue'

import EditorDialogHost, {
  createEditorDialogController,
} from '@/components/editor/EditorDialogHost.vue'
import EditorShell from '@/components/editor/EditorShell.vue'
import EditorToolbar from '@/components/editor/EditorToolbar.vue'
import ModelLoadQueuePanel from '@/components/editor/ModelLoadQueuePanel.vue'
import ModelLoadingOverlay from '@/components/editor/ModelLoadingOverlay.vue'
import ModelStatusBar from '@/components/editor/ModelStatusBar.vue'
import ModelViewport from '@/components/editor/ModelViewport.vue'
import SceneTreePanel from '@/components/editor/SceneTreePanel.vue'
import UserDataInspector from '@/components/editor/UserDataInspector.vue'
import OptimizationPanel from '@/components/editor/OptimizationPanel.vue'
import { provideEditorSession } from '@/composables/useEditorSession'
import { createEditorSession } from '@/editor/createEditorSession'
import { handleHistoryShortcut } from '@/editor/historyShortcuts'
import {
  createModelLoadingProgressTracker,
  type ModelLoadingProgress,
} from '@/editor/modelLoadingProgress'
import type {
  ModelId,
  ObjectUuid,
  UserDataDraftWriteStamp,
} from '@/types/editor'
import type { UserDataValidationIssue } from '@/types/errors'
import type { JsonObject } from '@/types/json'

import { APP_TITLE } from './appMeta'

const pinia = getActivePinia()
if (pinia === undefined) {
  throw new Error('The model editor requires Pinia before App is mounted.')
}

const dialogController = createEditorDialogController()
const session = createEditorSession({
  pinia,
  confirmation: dialogController.gateway,
  importOptions: { resolveImportUnit: dialogController.resolveImportUnit },
})
const store = session.store
const inspectorTab = ref<'properties' | 'optimization'>('properties')
watch(inspectorTab, (tab) => {
  if (tab === 'optimization') void session.optimization.refreshService()
  else session.optimization.setView('original')
})

provideEditorSession(session)

const treeSearchQuery = ref('')
const expandedTreeKeys = ref<string[] | undefined>()
const viewportError = ref<string | null>(null)
const loadingTracker = createModelLoadingProgressTracker()
const loadingProgress = shallowRef<ModelLoadingProgress | null>(null)
watch(
  () => [store.queueItems, store.workspaceGeneration] as const,
  ([items, generation]) => {
    loadingProgress.value = loadingTracker.update(items, generation)
  },
  { immediate: true, flush: 'sync' },
)
const visibleLoadingProgress = computed(() =>
  viewportError.value === null && !store.operationFlags.isClearingWorkspace
    ? loadingProgress.value
    : null,
)
let feedbackSequence = 0

const totalBytes = computed(() =>
  store.models.reduce((total, model) => total + model.byteLength, 0),
)

const queueActionsDisabled = computed(
  () =>
    store.workspacePhase === 'exporting'
    || store.operationFlags.isRemovingModel
    || store.operationFlags.isClearingWorkspace,
)

const busy = computed(
  () =>
    store.workspacePhase === 'exporting'
    || store.operationFlags.isApplyingDraft
    || store.operationFlags.isReplayingHistory
    || store.operationFlags.isRemovingModel
    || store.operationFlags.isClearingWorkspace,
)

const inspectorDisabled = computed(() => busy.value)
const selectedInspectorObject = computed(() => {
  const object = store.selectedObjectSummary
  const model = store.models.find((entry) => entry.modelId === store.selectedModelId)
  return object !== null && object.name.trim().length === 0 && model?.rootUuid === object.uuid
    ? { ...object, name: model.displayName }
    : object
})
const selectedModelDetails = computed(() => {
  const model = store.models.find((entry) => entry.modelId === store.selectedModelId)
  return model === undefined ? null : {
    sourceName: model.sourceName,
    units: model.units,
    dimensions: model.dimensions ?? null,
  }
})

const busyLabel = computed(() => {
  if (store.workspacePhase === 'exporting') {
    return '正在生成 GLB'
  }
  if (store.operationFlags.isApplyingDraft) {
    return '正在应用 userData'
  }
  if (store.operationFlags.isReplayingHistory) {
    return '正在恢复编辑历史'
  }
  if (store.operationFlags.isRemovingModel) {
    return '正在移除模型'
  }
  if (store.operationFlags.isClearingWorkspace) {
    return '正在清空工作区'
  }
  return '正在处理'
})

function reportInteractionError(
  title: string,
): void {
  store.addFeedback({
    id: `app-interaction:${++feedbackSequence}`,
    level: 'error',
    title,
    detail: '操作未能完成，请查看工作区状态并重试。',
    persistent: true,
  })
}

function runSessionOperation(
  operation: () => Promise<unknown>,
): void {
  // Session owns diagnostics and user-facing feedback for domain failures.
  // Consume the rejection here so template event handlers never leak it.
  void operation().catch(() => undefined)
}

function appendFiles(files: File[]): void {
  try {
    session.appendFiles(files)
  } catch {
    reportInteractionError('模型批次未能加入队列')
  }
}

function requestSelection(uuid: ObjectUuid): void {
  runSessionOperation(() => session.requestSelection(uuid))
}

function exportModel(modelId: ModelId): void {
  runSessionOperation(() => session.exportModel(modelId))
}

function updateStructuredDraft(
  value: JsonObject,
  stamp: UserDataDraftWriteStamp,
): void {
  // Form emits a JSON-text mirror with the same stamp. Commit only its
  // structured primary event so one user edit produces one Store write.
  if (store.userDataEditorMode === 'form') {
    session.updateStructuredUserDataDraft(value, stamp)
  }
}

function updateJsonDraft(
  value: string,
  stamp: UserDataDraftWriteStamp,
): void {
  // JSON emits a parsed-draft mirror when valid. The text event is primary
  // because it must also preserve invalid source text.
  if (store.userDataEditorMode === 'json') {
    session.updateJsonUserDataDraft(value, stamp)
  }
}

function updateInvalidFormDraft(
  issues: UserDataValidationIssue[],
  stamp: UserDataDraftWriteStamp,
): void {
  if (store.userDataEditorMode === 'form') {
    session.updateInvalidUserDataDraft(issues, stamp)
  }
}

function toggleQueue(): void {
  store.updateLayout({
    queueTrayOpen: !store.layout.queueTrayOpen,
  })
}

function retryQueueItem(
  queueItemId: Parameters<typeof session.retryQueueItem>[0],
  dependencies?: File[],
): void {
  try {
    session.retryQueueItem(queueItemId, dependencies)
  } catch {
    reportInteractionError('无法重试队列项')
  }
}

function removeQueueItem(queueItemId: Parameters<
  typeof session.removeQueueItem
>[0]): void {
  try {
    session.removeQueueItem(queueItemId)
  } catch {
    reportInteractionError('无法移除队列项')
  }
}

watch(
  () => store.workspaceGeneration,
  () => {
    treeSearchQuery.value = ''
    expandedTreeKeys.value = undefined
    dialogController.resetImportUnits()
  },
)

const onHistoryKeydown = (event: KeyboardEvent): void => {
  handleHistoryShortcut(event, store.operationAvailability, {
    undo: () => runSessionOperation(session.undo),
    redo: () => runSessionOperation(session.redo),
  })
}

onMounted(() => window.addEventListener('keydown', onHistoryKeydown))

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onHistoryKeydown)
  dialogController.dispose()
  session.dispose()
})
</script>

<template>
  <EditorShell
    :layout="store.layout"
    :can-add-batch="store.operationAvailability.canAddBatch"
    :has-models="store.hasModels"
    :viewport-blocked="viewportError !== null"
    :loading="visibleLoadingProgress !== null"
    :busy="busy"
    :busy-label="busyLabel"
    :feedback="store.feedback"
    @update:layout="store.updateLayout($event)"
    @add-files="appendFiles"
    @dismiss-feedback="store.dismissFeedback($event)"
  >
    <template #toolbar>
      <h1 class="editor-app__title">
        {{ APP_TITLE }}
      </h1>
      <EditorToolbar
        :availability="store.operationAvailability"
        :model-count="store.models.length"
        :queue-count="store.queueItems.length"
        :queue-tray-open="store.layout.queueTrayOpen"
        :transform-mode="store.transformMode"
        @add-files="appendFiles"
        @export-all="runSessionOperation(session.exportAll)"
        @export-selected="
          runSessionOperation(session.exportSelectedModel)
        "
        @remove-selected-model="
          runSessionOperation(session.removeSelectedModel)
        "
        @clear-workspace="
          runSessionOperation(session.clearWorkspace)
        "
        @fit-view="session.frameAll()"
        @focus-selection="session.frameSelectedModel()"
        @transform-mode="session.setTransformMode($event)"
        @reset-selected-transform="session.resetSelectedTransform()"
        @undo="runSessionOperation(session.undo)"
        @redo="runSessionOperation(session.redo)"
        @toggle-queue="toggleQueue"
      />
    </template>

    <template #tree>
      <SceneTreePanel
        :nodes="store.sceneTree"
        :selected-key="store.selectedUuid"
        :search-query="treeSearchQuery"
        :expanded-keys="expandedTreeKeys"
        @request-select="requestSelection"
        @export-model="exportModel"
        @update:search-query="treeSearchQuery = $event"
        @update:expanded-keys="expandedTreeKeys = $event"
      />
    </template>

    <template #viewport>
      <ModelViewport
        :port="session"
        :has-models="store.hasModels"
        :disabled="!store.operationAvailability.canUseViewport || visibleLoadingProgress !== null"
        :inert="visibleLoadingProgress !== null ? true : undefined"
        :aria-busy="visibleLoadingProgress !== null"
        :drop-disabled="
          busy || !store.operationAvailability.canAddBatch
        "
        :show-empty-state="false"
        @error-change="viewportError = $event"
        @selection-error="
          reportInteractionError('无法从视口选择对象')
        "
      />
      <ModelLoadingOverlay
        v-if="visibleLoadingProgress !== null"
        :progress="visibleLoadingProgress"
      />
      <div
        v-if="inspectorTab === 'optimization' && session.optimization.state.status === 'ready' && !session.optimization.state.applied && session.optimization.state.view === 'split'"
        class="editor-app__comparison"
        aria-label="左侧原始模型，右侧优化后模型"
      >
        <span>原始</span><span>优化后</span>
      </div>
    </template>

    <template #inspector>
      <div class="editor-app__inspector">
        <nav
          class="editor-app__tabs"
          aria-label="模型检查器"
        >
          <button
            type="button"
            :aria-pressed="inspectorTab === 'properties'"
            @click="inspectorTab = 'properties'"
          >
            属性
          </button>
          <button
            type="button"
            :aria-pressed="inspectorTab === 'optimization'"
            @click="inspectorTab = 'optimization'"
          >
            优化
          </button>
        </nav>
        <UserDataInspector
          v-show="inspectorTab === 'properties'"
          :model-details="selectedModelDetails"
          :selection="selectedInspectorObject"
          :is-virtual-root="false"
          :draft="store.userDataDraft"
          :baseline="store.userDataBaseline"
          :json-text="store.userDataJsonText"
          :mode="store.userDataEditorMode"
          :dirty="store.userDataDraftDirty"
          :draft-revision="store.userDataDraftRevision"
          :validation-issues="store.validationIssues"
          :applying="store.operationFlags.isApplyingDraft"
          :disabled="inspectorDisabled"
          @update:draft="updateStructuredDraft"
          @update:json-text="updateJsonDraft"
          @invalid-edit="updateInvalidFormDraft"
          @request-mode="
            runSessionOperation(() => session.requestEditorMode($event))
          "
          @apply="
            runSessionOperation(session.applyUserDataDraft)
          "
          @cancel="session.discardUserDataDraft()"
        />
        <OptimizationPanel
          v-if="inspectorTab === 'optimization'"
          :state="session.optimization.state"
          :parameters="session.optimization.parameters"
          @start="session.optimization.start()"
          @parameters-change="session.optimization.updateParameters($event)"
          @view-change="session.optimization.setView($event)"
          @display-change="session.optimization.setDisplay($event)"
          @apply="session.optimization.apply()"
          @download="session.optimization.download()"
          @close="session.optimization.close()"
          @refresh-service="session.optimization.refreshService()"
        />
      </div>
    </template>

    <template #queue>
      <ModelLoadQueuePanel
        :items="store.queueItems"
        :open="store.layout.queueTrayOpen"
        :actions-disabled="queueActionsDisabled"
        @retry="retryQueueItem"
        @remove="removeQueueItem"
        @toggle="toggleQueue"
      />
    </template>

    <template #status>
      <ModelStatusBar
        :model-count="store.models.length"
        :total-bytes="totalBytes"
        :statistics="store.aggregateStatistics"
        :queue-items="store.queueItems"
        :queue-phase="store.queuePhase"
        :workspace-phase="store.workspacePhase"
      />
    </template>

    <template #dialogs>
      <EditorDialogHost :controller="dialogController" />
    </template>
  </EditorShell>
</template>

<style scoped>
.editor-app__comparison { position: absolute; inset: 0; pointer-events: none; display: grid; grid-template-columns: 1fr 1fr; z-index: 1; }
.editor-app__comparison span { padding: 12px; color: #efeee9; font-size: 11px; text-shadow: 0 1px 4px #000; }
.editor-app__comparison span + span { border-left: 1px solid #a6a6a655; }
.editor-app__inspector { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.editor-app__inspector > :last-child { flex: 1; min-height: 0; }
/* The tabs replace the standalone inspector heading. Its hidden title remains
   the aside's accessible label; avoid spending a second row on "属性". */
.editor-app__inspector :deep(.inspector-header) { display: none; }
.editor-app__tabs { display: flex; gap: 4px; padding: 8px 16px; border-bottom: 1px solid var(--line, #dedbd4); flex-shrink: 0; }
.editor-app__tabs button { border: 0; background: transparent; color: var(--text-secondary, #777269); padding: 6px 14px; border-radius: 5px; cursor: pointer; font: inherit; font-size: 12px; }
.editor-app__tabs button[aria-pressed="true"] { background: #ede6dc; color: #8d5230; font-weight: 600; }
.editor-app__tabs button:focus-visible { outline: 2px solid #a66d48; outline-offset: 2px; }
.editor-app__title {
  position: absolute;
  overflow: hidden;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
