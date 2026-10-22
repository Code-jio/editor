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
const inspectorTitleId = `${useId()}-user-data-title`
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

watch(selectionKey, () => {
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
      <div>
        <p class="eyebrow">
          Object metadata
        </p>
        <h2 :id="inspectorTitleId">
          userData inspector
        </h2>
      </div>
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
      <strong>Scene root</strong>
      <p>The workspace root is read-only. Select a model object to edit metadata.</p>
    </section>

    <section
      v-else-if="selection === null || editableDraft === null"
      class="readonly-state"
      aria-live="polite"
    >
      <strong>Select an object</strong>
      <p>Choose a model node in the tree to inspect its userData.</p>
    </section>

    <template v-else>
      <section
        class="selection-summary"
        aria-label="Selected object"
      >
        <div>
          <strong>{{ selection.name || 'Unnamed object' }}</strong>
          <span>{{ selection.hierarchyPath }}</span>
        </div>
        <span :class="['draft-status', { changed: dirty || locallyChanged }]">
          {{ dirty || locallyChanged ? 'Draft changed' : 'Saved state' }}
        </span>
      </section>

      <p v-if="selection.objectType === 'Points'">
        此处编辑整份点云的业务属性。强度、分类等逐点数据单独保存，并随 GLB 导出。
      </p>

      <div
        class="mode-tabs"
        role="tablist"
        aria-label="Metadata editor mode"
      >
        <button
          id="metadata-form-tab"
          ref="formTab"
          type="button"
          role="tab"
          data-mode="form"
          aria-controls="metadata-form-panel"
          :aria-selected="mode === 'form'"
          :tabindex="mode === 'form' ? 0 : -1"
          :disabled="disabled"
          @click="requestMode('form')"
          @keydown="handleModeKeydown($event, 'form')"
        >
          Form
        </button>
        <button
          id="metadata-json-tab"
          ref="jsonTab"
          type="button"
          role="tab"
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
        Repair or cancel the invalid metadata before switching editor modes.
      </p>

      <section
        v-if="hasGltfExtensions"
        class="extension-note"
        data-testid="gltf-extensions-note"
        aria-label="glTF extension metadata note"
      >
        <strong>Reserved exporter metadata</strong>
        <p>
          This value is preserved as metadata, but it is not authored as a glTF
          extension by this editor. Export preflight may report it.
        </p>
      </section>

      <section
        v-if="mode === 'form'"
        id="metadata-form-panel"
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

      <footer class="action-bar">
        <p
          class="action-status"
          aria-live="polite"
        >
          <template v-if="hasBlockingIssue">
            Resolve validation errors before applying.
          </template>
          <template v-else-if="dirty || locallyChanged">
            Unapplied metadata changes.
          </template>
          <template v-else>
            No unapplied changes.
          </template>
        </p>
        <button
          class="cancel-button"
          data-testid="cancel"
          type="button"
          :disabled="disabled"
          @click="cancelDraft"
        >
          Cancel
        </button>
        <button
          class="apply-button"
          data-testid="apply"
          type="button"
          :disabled="!canApply"
          @click="applyDraft"
        >
          {{ applying ? 'Applying…' : 'Apply' }}
        </button>
      </footer>
    </template>
  </aside>
</template>

<style scoped>
.inspector {
  display: grid;
  gap: 0.9rem;
  min-width: 0;
  padding: 1rem;
  border: 1px solid #263947;
  background: #0d151b;
  color: #d9e7ef;
  font-family: "IBM Plex Sans", sans-serif;
}

.inspector-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  padding-bottom: 0.75rem;
  border-bottom: 1px solid #263947;
}

.eyebrow {
  margin: 0 0 0.2rem;
  color: #35c7d7;
  font: 0.66rem "IBM Plex Mono", monospace;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.inspector h2 {
  margin: 0;
  color: #f2f7fa;
  font-size: 1rem;
  font-weight: 600;
}

.object-type {
  padding: 0.2rem 0.4rem;
  border: 1px solid #365063;
  color: #9bb1c0;
  font: 0.65rem "IBM Plex Mono", monospace;
}

.readonly-state {
  padding: 1.1rem;
  border: 1px dashed #365063;
  background: #111a21;
}

.readonly-state strong {
  color: #f2f7fa;
}

.readonly-state p {
  margin: 0.35rem 0 0;
  color: #8fa5b6;
  font-size: 0.78rem;
  line-height: 1.5;
}

.selection-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}

.selection-summary div {
  display: grid;
  gap: 0.15rem;
  min-width: 0;
}

.selection-summary strong {
  overflow: hidden;
  color: #f2f7fa;
  font-size: 0.86rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.selection-summary span:not(.draft-status) {
  overflow: hidden;
  color: #8197a6;
  font: 0.67rem "IBM Plex Mono", monospace;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.draft-status {
  flex: none;
  padding: 0.25rem 0.45rem;
  border-left: 2px solid #4d6473;
  color: #8fa5b6;
  font-size: 0.68rem;
}

.draft-status.changed {
  border-left-color: #e4b75c;
  color: #e4b75c;
}

.mode-tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  border-bottom: 1px solid #365063;
}

.mode-tabs button {
  padding: 0.55rem 0.7rem;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: #8fa5b6;
  cursor: pointer;
  font: 0.74rem "IBM Plex Sans", sans-serif;
}

.mode-tabs button[aria-selected="true"] {
  border-bottom-color: #35c7d7;
  color: #eaf7fa;
  background: #13232b;
}

.mode-tabs button:focus-visible {
  outline: 2px solid #35c7d7;
  outline-offset: -2px;
}

.switch-error {
  margin: 0;
  padding: 0.45rem 0.6rem;
  border-left: 2px solid #ee6b69;
  background: #211417;
  color: #ff8e8c;
  font-size: 0.73rem;
}

.extension-note {
  padding: 0.65rem 0.75rem;
  border-left: 2px solid #e4b75c;
  background: #201c12;
}

.extension-note strong {
  color: #f0ca79;
  font-size: 0.75rem;
}

.extension-note p {
  margin: 0.25rem 0 0;
  color: #c9b887;
  font-size: 0.72rem;
  line-height: 1.45;
}

.action-bar {
  display: grid;
  grid-template-columns: 1fr auto auto;
  gap: 0.5rem;
  align-items: center;
  padding-top: 0.8rem;
  border-top: 1px solid #263947;
}

.action-status {
  margin: 0;
  color: #8fa5b6;
  font-size: 0.69rem;
}

.cancel-button,
.apply-button {
  min-width: 4.7rem;
  min-height: 2rem;
  border-radius: 2px;
  cursor: pointer;
  font: 0.72rem "IBM Plex Sans", sans-serif;
}

.cancel-button {
  border: 1px solid #365063;
  background: #18242d;
  color: #c7d7e0;
}

.apply-button {
  border: 1px solid #35c7d7;
  background: #16343a;
  color: #e6fdff;
}

.apply-button:disabled {
  border-color: #344650;
  background: #172127;
  color: #647783;
  cursor: not-allowed;
}

@media (max-width: 720px) {
  .action-bar {
    grid-template-columns: 1fr 1fr;
  }

  .action-status {
    grid-column: 1 / -1;
  }
}
</style>
