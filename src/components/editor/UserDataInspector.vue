<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'

import UserDataFormEditor from '@/components/editor/UserDataFormEditor.vue'
import UserDataJsonEditor from '@/components/editor/UserDataJsonEditor.vue'
import type {
  SelectedObjectDto,
  UserDataDraftWriteStamp,
  UserDataEditStamp,
} from '@/types/editor'
import type { UserDataValidationIssue } from '@/types/errors'
import type { JsonObject } from '@/types/json'
import type { ModelUnitInfo } from '@/types/modelUnits'
import { userDataCodec } from '@/utils/userDataCodec'

type EditorMode = 'form' | 'json'

const props = defineProps<{
  selection: SelectedObjectDto | null
  isVirtualRoot: boolean
  draft: JsonObject | null
  baseline: JsonObject | null
  jsonText: string
  mode: EditorMode
  dirty: boolean
  draftRevision: number
  validationIssues: readonly UserDataValidationIssue[]
  applying: boolean
  disabled?: boolean
  modelDetails?: {
    units?: ModelUnitInfo
    dimensions: readonly [number, number, number] | null
    sourceName: string
  } | null
}>()

const emit = defineEmits<{
  'update:draft': [value: JsonObject, stamp: UserDataDraftWriteStamp]
  'update:json-text': [value: string, stamp: UserDataDraftWriteStamp]
  'validation-change': [issues: UserDataValidationIssue[]]
  'invalid-edit': [
    issues: UserDataValidationIssue[],
    stamp: UserDataDraftWriteStamp,
  ]
  'request-mode': [mode: EditorMode]
  apply: []
  cancel: []
}>()

const localIssues = ref<UserDataValidationIssue[]>([])
const locallyChanged = ref(false)
const switchBlocked = ref(false)
const editResetGeneration = ref(0)
const formTab = ref<HTMLButtonElement | null>(null)
const jsonTab = ref<HTMLButtonElement | null>(null)
const objectDetailsButton = ref<HTMLButtonElement | null>(null)
const objectDetailsOpen = ref(false)
const inspectorTitleId = `${useId()}-user-data-title`
const objectDetailsId = `${useId()}-object-details`

const modelSourceUnit = computed(() => {
  const units = props.modelDetails?.units
  if (units === undefined) {
    return '未记录'
  }
  const labels: Record<string, string> = {
    mm: '毫米 (mm)',
    cm: '厘米 (cm)',
    m: '米 (m)',
    in: '英寸 (in)',
    ft: '英尺 (ft)',
    um: '微米 (µm)',
    km: '千米 (km)',
    file: '文件声明（已换算）',
    custom: '文件自定义单位',
  }
  const origin = units.origin === 'file'
    ? '文件声明'
    : units.origin === 'user' ? '手动指定' : '默认值'
  if (units.sourceUnit === 'file') {
    return labels.file
  }
  return `${labels[units.sourceUnit] ?? units.sourceUnit} · ${origin}`
})

const modelDimensions = computed(() => {
  const dimensions = props.modelDetails?.dimensions
  if (dimensions === undefined || dimensions === null) {
    return '暂无可测量几何体'
  }
  return `${dimensions.map((value) => value.toLocaleString('zh-CN', {
    maximumSignificantDigits: 6,
  })).join(' × ')} m`
})
let latestLocalDraft: JsonObject | null = null
let activeDraftRevision = props.draftRevision
let focusRequestSequence = 0
let pendingFocusRequest: {
  mode: EditorMode
  sequence: number
} | null = null

const selectionKey = computed(() =>
  props.selection === null
    ? ''
    : JSON.stringify([props.selection.modelId, props.selection.uuid]),
)

const editableDraft = computed(() =>
  props.selection !== null &&
  !props.isVirtualRoot &&
  props.draft !== null &&
  props.baseline !== null
    ? props.draft
    : null,
)

const combinedIssues = computed(() => [
  ...props.validationIssues,
  ...localIssues.value,
])

const hasBlockingIssue = computed(() =>
  combinedIssues.value.some((issue) => issue.severity === 'error'),
)

const canApply = computed(
  () =>
    !props.disabled &&
    !props.applying &&
    !hasBlockingIssue.value &&
    (props.dirty || locallyChanged.value),
)

const hasGltfExtensions = computed(() => {
  if (
    props.draft !== null &&
    Object.prototype.hasOwnProperty.call(props.draft, 'gltfExtensions')
  ) {
    return true
  }
  return combinedIssues.value.some(
    (issue) => issue.code === 'GLTF_EXTENSIONS_PRESENT',
  )
})

function handleValidation(
  nextIssues: UserDataValidationIssue[],
  editStamp?: UserDataEditStamp,
): void {
  localIssues.value = nextIssues
  switchBlocked.value = false
  emit('validation-change', nextIssues)
  if (
    props.mode !== 'form'
    || editStamp === undefined
    || !nextIssues.some((issue) => issue.severity === 'error')
  ) {
    return
  }
  const stamp = localWriteStamp(editStamp)
  if (stamp === null) {
    return
  }
  locallyChanged.value = true
  emit(
    'invalid-edit',
    nextIssues.map((issue) => ({ ...issue })),
    stamp,
  )
}

function localWriteStamp(
  stamp: UserDataEditStamp,
): UserDataDraftWriteStamp | null {
  if (props.selection === null) {
    return null
  }
  return {
    ...stamp,
    modelId: props.selection.modelId,
    objectUuid: props.selection.uuid,
  }
}

function handleFormChange(
  value: JsonObject,
  editStamp: UserDataEditStamp,
): void {
  const stamp = localWriteStamp(editStamp)
  if (stamp === null) {
    return
  }
  const localSnapshot = userDataCodec.clone(value)
  const jsonSnapshot = JSON.stringify(localSnapshot, null, 2)
  locallyChanged.value = true
  latestLocalDraft = localSnapshot
  emit('update:draft', userDataCodec.clone(localSnapshot), { ...stamp })
  emit('update:json-text', jsonSnapshot, { ...stamp })
}

function handleJsonText(
  value: string,
  editStamp: UserDataEditStamp,
): void {
  const stamp = localWriteStamp(editStamp)
  if (stamp === null) {
    return
  }
  locallyChanged.value = true
  emit('update:json-text', value, stamp)
}

function handleJsonChange(
  value: JsonObject,
  editStamp: UserDataEditStamp,
): void {
  const stamp = localWriteStamp(editStamp)
  if (stamp === null) {
    return
  }
  const localSnapshot = userDataCodec.clone(value)
  locallyChanged.value = true
  latestLocalDraft = localSnapshot
  emit('update:draft', userDataCodec.clone(localSnapshot), stamp)
}

function clearPendingFocusRequest(): void {
  focusRequestSequence += 1
  pendingFocusRequest = null
}

function requestMode(mode: EditorMode, force = false): boolean {
  clearPendingFocusRequest()
  if (props.disabled) {
    return false
  }
  if (!force && mode === props.mode) {
    return true
  }
  if (hasBlockingIssue.value) {
    switchBlocked.value = true
    return false
  }
  switchBlocked.value = false
  emit('request-mode', mode)
  return true
}

function handleModeKeydown(event: KeyboardEvent, currentMode: EditorMode): void {
  let targetMode: EditorMode | null = null

  if (event.key === 'Home') {
    targetMode = 'form'
  } else if (event.key === 'End') {
    targetMode = 'json'
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    targetMode = currentMode === 'form' ? 'json' : 'form'
  }

  if (targetMode === null) {
    return
  }

  event.preventDefault()
  if (requestMode(targetMode, true)) {
    focusRequestSequence += 1
    pendingFocusRequest = {
      mode: targetMode,
      sequence: focusRequestSequence,
    }
  }
}

function applyDraft(): void {
  if (!canApply.value) {
    return
  }
  emit('apply')
}

function cancelDraft(): void {
  if (props.disabled) {
    return
  }
  locallyChanged.value = false
  localIssues.value = []
  switchBlocked.value = false
  latestLocalDraft = null
  editResetGeneration.value += 1
  clearPendingFocusRequest()
  emit('cancel')
}

function closeObjectDetails(): void {
  objectDetailsOpen.value = false
  objectDetailsButton.value?.focus()
}

watch(selectionKey, () => {
  objectDetailsOpen.value = false
  activeDraftRevision = props.draftRevision
  locallyChanged.value = false
  localIssues.value = []
  switchBlocked.value = false
  latestLocalDraft = null
  clearPendingFocusRequest()
  emit('validation-change', [])
})

watch(
  () => props.draftRevision,
  (draftRevision) => {
    if (draftRevision <= activeDraftRevision) {
      return
    }

    activeDraftRevision = draftRevision
    locallyChanged.value = false
    localIssues.value = []
    switchBlocked.value = false
    latestLocalDraft = null
  },
)

watch(
  () => props.mode,
  (mode) => {
    const request = pendingFocusRequest
    if (request === null) {
      return
    }
    pendingFocusRequest = null
    if (
      request.mode !== mode ||
      request.sequence !== focusRequestSequence
    ) {
      return
    }
    const target = mode === 'form' ? formTab.value : jsonTab.value
    target?.focus()
  },
)

watch(
  () =>
    [
      props.draft,
      props.baseline,
      props.dirty,
      props.validationIssues,
    ] as const,
  () => {
    if (props.draftRevision < activeDraftRevision) {
      return
    }

    if (
      !locallyChanged.value ||
      hasBlockingIssue.value ||
      props.dirty ||
      props.draft === null ||
      props.baseline === null ||
      latestLocalDraft === null
    ) {
      return
    }

    if (
      userDataCodec.equals(props.draft, props.baseline) &&
      userDataCodec.equals(props.draft, latestLocalDraft)
    ) {
      locallyChanged.value = false
      localIssues.value = []
      switchBlocked.value = false
      latestLocalDraft = null
      emit('validation-change', [])
    }
  },
  { deep: true },
)
</script>

<template>
  <aside
    class="inspector"
    data-testid="user-data-inspector"
    :aria-labelledby="inspectorTitleId"
  >
    <header class="inspector-header">
      <h2 :id="inspectorTitleId">
        属性
      </h2>
      <span
        v-if="selection !== null && !isVirtualRoot"
        class="object-type"
      >
        {{ selection.objectType }}
      </span>
    </header>

    <section
      v-if="isVirtualRoot"
      class="readonly-state"
      aria-live="polite"
    >
      <p>场景根节点只读，请选择模型中的对象。</p>
    </section>

    <section
      v-else-if="selection === null || editableDraft === null"
      class="readonly-state"
      aria-live="polite"
    >
      <p>选择一个对象以编辑属性。</p>
    </section>

    <template v-else>
      <div class="inspector-body">
        <section
          class="selection-summary"
          aria-label="当前对象"
        >
          <div class="selection-summary__identity">
            <strong :title="selection.name || '未命名对象'">{{ selection.name || '未命名对象' }}</strong>
            <button
              ref="objectDetailsButton"
              type="button"
              class="object-details-toggle"
              aria-label="对象详情"
              :aria-expanded="objectDetailsOpen"
              :aria-controls="objectDetailsId"
              @click="objectDetailsOpen = !objectDetailsOpen"
              @keydown.esc="closeObjectDetails"
            >
              详情
            </button>
          </div>
          <div
            v-if="objectDetailsOpen"
            :id="objectDetailsId"
            class="object-details"
            @keydown.esc="closeObjectDetails"
          >
            <dl>
              <dt>对象路径</dt>
              <dd>{{ selection.hierarchyPath }}</dd>
              <template v-if="modelDetails != null">
                <dt>所属模型</dt>
                <dd>{{ modelDetails.sourceName }}</dd>
                <dt>源单位</dt>
                <dd data-testid="model-source-unit">
                  {{ modelSourceUnit }}
                </dd>
                <template v-if="modelDetails.units !== undefined">
                  <dt>导入缩放</dt>
                  <dd data-testid="model-import-scale">
                    × {{ modelDetails.units.metersPerUnit }} → 米
                  </dd>
                </template>
                <dt>实际尺寸 · X × Y × Z</dt>
                <dd data-testid="model-dimensions">
                  {{ modelDimensions }}
                </dd>
              </template>
            </dl>
            <p v-if="modelDetails?.units?.note">
              {{ modelDetails.units.note }}
            </p>
            <p v-if="selection.objectType === 'Points'">
              此处编辑整份点云的业务属性。强度、分类等逐点数据单独保存，并随 GLB 导出。
            </p>
          </div>
        </section>

        <div
          class="mode-tabs"
          role="tablist"
          aria-label="属性编辑方式"
        >
          <button
            id="metadata-form-tab"
            ref="formTab"
            type="button"
            role="tab"
            aria-label="表单"
            data-mode="form"
            aria-controls="metadata-form-panel"
            :aria-selected="mode === 'form'"
            :tabindex="mode === 'form' ? 0 : -1"
            :disabled="disabled"
            @click="requestMode('form')"
            @keydown="handleModeKeydown($event, 'form')"
          >
            表单
          </button>
          <button
            id="metadata-json-tab"
            ref="jsonTab"
            type="button"
            role="tab"
            aria-label="JSON"
            data-mode="json"
            aria-controls="metadata-json-panel"
            :aria-selected="mode === 'json'"
            :tabindex="mode === 'json' ? 0 : -1"
            :disabled="disabled"
            @click="requestMode('json')"
            @keydown="handleModeKeydown($event, 'json')"
          >
            JSON
          </button>
        </div>

        <p
          v-if="switchBlocked"
          class="switch-error"
          role="alert"
        >
          请修正无效的属性，或取消当前更改后再切换编辑方式。
        </p>

        <section
          v-if="hasGltfExtensions"
          class="extension-note"
          data-testid="gltf-extensions-note"
          aria-label="glTF 扩展属性说明"
        >
          <strong>保留的导出属性</strong>
          <p>
            此字段会作为普通属性保留，不会被写入为 glTF 扩展。导出检查可能会提示这一区别。
          </p>
        </section>

        <section
          v-if="mode === 'form'"
          id="metadata-form-panel"
          class="metadata-editor-panel"
          role="tabpanel"
          aria-labelledby="metadata-form-tab"
        >
          <UserDataFormEditor
            :model-value="editableDraft"
            :selection-key="selectionKey"
            :reset-generation="editResetGeneration"
            :sync-revision="draftRevision"
            :readonly="disabled"
            @change="handleFormChange"
            @validation-change="handleValidation"
          />
        </section>

        <section
          v-else
          id="metadata-json-panel"
          class="metadata-editor-panel metadata-editor-panel--json"
          role="tabpanel"
          aria-labelledby="metadata-json-tab"
        >
          <UserDataJsonEditor
            :model-value="jsonText"
            :selection-key="selectionKey"
            :reset-generation="editResetGeneration"
            :sync-revision="draftRevision"
            :readonly="disabled"
            @update:model-value="handleJsonText"
            @change="handleJsonChange"
            @validation-change="handleValidation"
          />
        </section>
      </div>

      <footer class="action-bar">
        <p
          v-if="hasBlockingIssue || dirty || locallyChanged"
          class="action-status"
          aria-live="polite"
        >
          <template v-if="hasBlockingIssue">
            请先修正错误，再应用更改。
          </template>
          <template v-else-if="dirty || locallyChanged">
            未应用更改
          </template>
        </p>
        <button
          class="cancel-button"
          aria-label="取消"
          data-testid="cancel"
          type="button"
          :disabled="disabled"
          @click="cancelDraft"
        >
          取消
        </button>
        <button
          class="apply-button"
          :aria-label="applying ? '应用中…' : '应用更改'"
          data-testid="apply"
          type="button"
          :disabled="!canApply"
          @click="applyDraft"
        >
          {{ applying ? '应用中…' : '应用更改' }}
        </button>
      </footer>
    </template>
  </aside>
</template>

<style scoped>
.inspector {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  overflow: hidden;
  background: var(--editor-panel);
  color: var(--editor-text);
  font-family: "IBM Plex Sans", sans-serif;
}

.inspector-header {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 48px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--editor-border);
}

.inspector h2 {
  margin: 0;
  font-size: 14px;
  line-height: 1.4;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.object-type {
  max-width: 115px;
  overflow: hidden;
  padding: 5px 8px;
  border: 1px solid var(--editor-border);
  border-radius: 5px;
  background: var(--editor-bg);
  color: var(--editor-text-muted);
  font: 10px/1.4 "IBM Plex Mono", monospace;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.readonly-state {
  margin: 20px 16px;
}

.readonly-state p {
  max-width: 260px;
  margin: 0;
  color: var(--editor-text-muted);
  font-size: 12px;
  line-height: 1.9;
}

.inspector-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  padding: 12px 16px 16px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}

.selection-summary {
  flex: none;
  min-width: 0;
}

.selection-summary__identity {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.selection-summary strong {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 14px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.object-details-toggle {
  flex: none;
  min-height: 32px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--editor-text-muted);
  font-size: 12px;
  cursor: pointer;
}

.object-details-toggle:hover,
.object-details-toggle[aria-expanded="true"] {
  background: var(--editor-bg);
  color: var(--editor-accent);
}

.object-details {
  margin-top: 8px;
  padding: 12px;
  border: 1px solid var(--editor-border);
  border-radius: 6px;
  background: var(--editor-bg);
  color: var(--editor-text-muted);
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.object-details dl,
.object-details dd {
  margin: 0;
}

.object-details dd + dt {
  margin-top: 10px;
}

.object-details dd {
  margin-top: 4px;
  color: var(--editor-text);
  font-family: "IBM Plex Mono", monospace;
}

.object-details p {
  margin: 12px 0 0;
}

.mode-tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  flex: none;
  gap: 3px;
  padding: 3px;
  border: 1px solid var(--editor-border);
  border-radius: 7px;
  background: var(--editor-bg);
}

.mode-tabs button {
  min-height: 33px;
  padding: 6px 12px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--editor-text-muted);
  cursor: pointer;
  font: 12px "IBM Plex Sans", sans-serif;
}

.mode-tabs button[aria-selected="true"] {
  border-color: var(--editor-border);
  background: var(--editor-panel);
  color: var(--editor-text);
  box-shadow: 0 1px 3px rgb(36 40 36 / 5%);
}

.mode-tabs button:hover:not(:disabled) {
  color: var(--editor-accent);
}

.mode-tabs button:focus-visible {
  outline: 2px solid var(--editor-focus);
  outline-offset: 1px;
}

.switch-error {
  margin: 0;
  padding: 10px 12px;
  border-left: 2px solid var(--editor-danger);
  border-radius: 3px;
  background: #fbebe7;
  color: var(--editor-danger);
  font-size: 12px;
  line-height: 1.6;
}

.extension-note {
  padding: 12px;
  border: 1px solid #e9d8ae;
  border-radius: 6px;
  background: #faf3e3;
  color: #7c6229;
}

.extension-note strong {
  font-size: 12px;
  font-weight: 500;
}

.extension-note p {
  margin: 5px 0 0;
  font-size: 11px;
  line-height: 1.6;
}

.metadata-editor-panel {
  min-width: 0;
}

.metadata-editor-panel--json {
  display: flex;
  flex: 1 0 260px;
}

.metadata-editor-panel--json :deep(.json-editor-panel) {
  flex: 1;
}

.action-bar {
  display: grid;
  grid-template-columns: 1fr 1.4fr;
  flex: none;
  gap: 10px;
  padding: 12px 16px;
  border-top: 1px solid var(--editor-border);
  background: var(--editor-panel);
}

.action-status {
  grid-column: 1 / -1;
  margin: 0 0 2px;
  color: var(--editor-text-muted);
  font-size: 11px;
  line-height: 1.5;
}

.cancel-button, .apply-button {
  min-width: 0;
  min-height: 36px;
  padding: 6px 12px;
  border-radius: 5px;
  cursor: pointer;
  font: 12px "IBM Plex Sans", sans-serif;
  transition: background 120ms, border-color 120ms;
}

.cancel-button {
  border: 1px solid var(--editor-border-strong);
  background: var(--editor-panel);
  color: var(--editor-text);
}

.cancel-button:hover:not(:disabled) {
  background: var(--editor-bg);
}

.apply-button {
  border: 1px solid var(--editor-accent);
  background: var(--editor-accent);
  color: #fffaf5;
}

.apply-button:hover:not(:disabled) {
  border-color: #983b1d;
  background: #983b1d;
}

.cancel-button:disabled, .apply-button:disabled {
  border-color: var(--editor-border);
  background: var(--editor-panel-raised);
  color: var(--editor-text-muted);
  cursor: not-allowed;
}

@media (max-height: 700px) {
  .inspector-header {
    padding: 10px 14px;
  }

  .inspector h2 {
    line-height: 1.3;
  }

  .inspector-body {
    gap: 12px;
    padding: 14px;
  }

  .mode-tabs button {
    min-height: 28px;
    padding: 4px 10px;
  }

  .action-bar {
    gap: 7px;
    padding: 10px 14px 12px;
  }

  .cancel-button,
  .apply-button {
    min-height: 32px;
  }

  .readonly-state {
    margin: 18px 14px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .cancel-button,
  .apply-button {
    transition: none;
  }
}
</style>
