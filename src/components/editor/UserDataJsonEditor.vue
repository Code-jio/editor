<script setup lang="ts">
import { onMounted, ref, useId, watch } from 'vue'

import type { UserDataValidationIssue } from '@/types/errors'
import type { UserDataEditStamp } from '@/types/editor'
import type { JsonObject } from '@/types/json'
import {
  contentFingerprint,
  recordBoundedFingerprint,
} from '@/utils/contentFingerprint'
import { userDataCodec } from '@/utils/userDataCodec'

const props = withDefaults(
  defineProps<{
    modelValue: string
    selectionKey: string
    resetGeneration: number
    syncRevision: number
    readonly?: boolean
  }>(),
  {
    readonly: false,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string, stamp: UserDataEditStamp]
  change: [value: JsonObject, stamp: UserDataEditStamp]
  'validation-change': [issues: UserDataValidationIssue[]]
}>()

const text = ref(props.modelValue)
const issues = ref<UserDataValidationIssue[]>([])
const editorId = useId()
const issueListId = `${editorId}-issues`
let activeSelectionKey = props.selectionKey
let activeResetGeneration = props.resetGeneration
let activeSyncRevision = props.syncRevision
let localSequence = 0
let latestLocalSequence = 0
let latestAcknowledgedSequence = 0
let revisionSealed = false
const textHistory = new Map<string, number>()

function resetAcknowledgementHistory(
  syncRevision: number,
  sealRevision = false,
): void {
  activeSyncRevision = syncRevision
  localSequence = 0
  latestLocalSequence = 0
  latestAcknowledgedSequence = 0
  revisionSealed = sealRevision
  textHistory.clear()
}

function recordLocalText(value: string): UserDataEditStamp {
  localSequence += 1
  latestLocalSequence = localSequence
  revisionSealed = false
  recordBoundedFingerprint(textHistory, value, localSequence)
  return {
    draftRevision: activeSyncRevision,
    sequence: localSequence,
  }
}

function shouldAcceptSynchronizedValue(
  value: string,
  syncRevision: number,
): boolean {
  if (syncRevision < activeSyncRevision) {
    return false
  }

  if (syncRevision > activeSyncRevision) {
    resetAcknowledgementHistory(syncRevision, true)
    return true
  }

  if (textHistory.size > 0) {
    const acknowledgementSequence = textHistory.get(
      contentFingerprint(value),
    )

    if (
      acknowledgementSequence === undefined ||
      acknowledgementSequence < latestLocalSequence ||
      acknowledgementSequence < latestAcknowledgedSequence
    ) {
      return false
    }

    latestAcknowledgedSequence = acknowledgementSequence
    textHistory.clear()
    revisionSealed = true
    return true
  }

  return !revisionSealed
}

function syntaxIssue(error: unknown): UserDataValidationIssue {
  const detail = error instanceof Error ? error.message : '未知解析错误。'
  return {
    path: '$',
    code: 'UNSUPPORTED_TYPE',
    severity: 'error',
    message: `JSON 格式无效： ${detail}`,
  }
}

function validateCurrent(
  emitChange: boolean,
  stamp?: UserDataEditStamp,
): void {
  let parsed: unknown
  try {
    parsed = JSON.parse(text.value) as unknown
  } catch (error) {
    issues.value = [syntaxIssue(error)]
    emit('validation-change', issues.value)
    return
  }

  const codecIssues = userDataCodec.validate(parsed)
  issues.value = codecIssues
  emit('validation-change', codecIssues)
  if (codecIssues.some((issue) => issue.severity === 'error')) {
    return
  }

  if (emitChange && stamp !== undefined) {
    emit('change', userDataCodec.normalize(parsed), stamp)
  }
}

function handleInput(): void {
  if (props.readonly) {
    return
  }
  const stamp = recordLocalText(text.value)
  emit('update:modelValue', text.value, stamp)
  validateCurrent(true, stamp)
}

watch(
  () =>
    [
      props.selectionKey,
      props.resetGeneration,
      props.syncRevision,
      props.modelValue,
    ] as const,
  ([selectionKey, resetGeneration, syncRevision, value]) => {
    if (
      selectionKey !== activeSelectionKey ||
      resetGeneration !== activeResetGeneration
    ) {
      activeSelectionKey = selectionKey
      activeResetGeneration = resetGeneration
      resetAcknowledgementHistory(syncRevision, true)
      text.value = value
      validateCurrent(false)
      return
    }

    if (!shouldAcceptSynchronizedValue(value, syncRevision)) {
      return
    }

    text.value = value
    validateCurrent(false)
  },
)

onMounted(() => {
  validateCurrent(false)
})
</script>

<template>
  <section
    class="json-editor-panel"
    aria-label="自定义属性 JSON 编辑器"
  >
    <label
      class="json-label"
      :for="editorId"
    >JSON 源代码</label>
    <textarea
      :id="editorId"
      v-model="text"
      class="json-editor"
      data-testid="json-editor"
      rows="18"
      spellcheck="false"
      aria-label="JSON 源代码"
      :aria-invalid="issues.some((issue) => issue.severity === 'error')"
      :aria-describedby="issues.length > 0 ? issueListId : undefined"
      :disabled="readonly"
      @input="handleInput"
    />

    <ul
      v-if="issues.length > 0"
      :id="issueListId"
      class="issue-list"
      aria-label="JSON 校验提示"
    >
      <li
        v-for="(validationIssue, index) in issues"
        :key="`${validationIssue.path}-${validationIssue.code}-${index}`"
        :class="`issue-${validationIssue.severity}`"
        :role="validationIssue.severity === 'error' ? 'alert' : undefined"
      >
        <code>{{ validationIssue.path }}</code>
        {{ validationIssue.message }}
      </li>
    </ul>
  </section>
</template>

<style scoped>
.json-editor-panel {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 10px;
}

.json-label {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.json-editor {
  flex: 1;
  width: 100%;
  min-height: 220px;
  height: auto;
  box-sizing: border-box;
  padding: 14px;
  resize: vertical;
  border: 1px solid var(--editor-border-strong);
  border-radius: 6px;
  background: var(--editor-bg);
  color: var(--editor-text);
  caret-color: var(--editor-accent);
  font: 12px/1.8 "IBM Plex Mono", monospace;
  tab-size: 2;
}

.json-editor:focus {
  border-color: var(--editor-accent);
  outline: 2px solid var(--editor-accent-soft);
  outline-offset: 1px;
}

.json-editor[aria-invalid="true"] {
  border-color: var(--editor-danger);
}

.issue-list {
  display: grid;
  gap: 5px;
  margin: 0;
  padding: 10px 12px 10px 28px;
  border-left: 2px solid var(--editor-danger);
  border-radius: 4px;
  background: #fbebe7;
  font-size: 11px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.issue-list code {
  margin-right: 5px;
  color: var(--editor-text);
}

.issue-error {
  color: var(--editor-danger);
}

.issue-warning {
  color: #7c6229;
}
@media (max-height: 700px) {
  .json-editor-panel {
    gap: 8px;
  }

  .json-editor {
    min-height: 180px;
    padding: 10px;
  }
}
</style>
