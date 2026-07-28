<script setup lang="ts">
import { onMounted, ref, useId, watch } from 'vue'

import type { UserDataValidationIssue } from '@/types/errors'
import type { JsonObject } from '@/types/json'
import { userDataCodec } from '@/utils/userDataCodec'

const props = withDefaults(
  defineProps<{
    modelValue: string
    selectionKey: string
    resetGeneration: number
    readonly?: boolean
  }>(),
  {
    readonly: false,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  change: [value: JsonObject]
  'validation-change': [issues: UserDataValidationIssue[]]
}>()

const text = ref(props.modelValue)
const issues = ref<UserDataValidationIssue[]>([])
const editorId = useId()
const issueListId = `${editorId}-issues`
let activeSelectionKey = props.selectionKey
let activeResetGeneration = props.resetGeneration
let localSequence = 0
let latestLocalSequence = 0
let latestAcknowledgedSequence = 0
let textHistory = new Map<string, number>()

function resetAcknowledgementHistory(): void {
  localSequence = 0
  latestLocalSequence = 0
  latestAcknowledgedSequence = 0
  textHistory = new Map()
}

function recordLocalText(value: string): void {
  localSequence += 1
  latestLocalSequence = localSequence
  textHistory.set(value, localSequence)
}

function syntaxIssue(error: unknown): UserDataValidationIssue {
  const detail = error instanceof Error ? error.message : 'Unknown parse error.'
  return {
    path: '$',
    code: 'UNSUPPORTED_TYPE',
    severity: 'error',
    message: `Invalid JSON: ${detail}`,
  }
}

function validateCurrent(emitChange: boolean): void {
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

  if (emitChange) {
    emit('change', userDataCodec.normalize(parsed))
  }
}

function handleInput(): void {
  if (props.readonly) {
    return
  }
  recordLocalText(text.value)
  emit('update:modelValue', text.value)
  validateCurrent(true)
}

watch(
  () =>
    [
      props.selectionKey,
      props.resetGeneration,
      props.modelValue,
    ] as const,
  ([selectionKey, resetGeneration, value]) => {
    if (
      selectionKey !== activeSelectionKey ||
      resetGeneration !== activeResetGeneration
    ) {
      activeSelectionKey = selectionKey
      activeResetGeneration = resetGeneration
      resetAcknowledgementHistory()
      text.value = value
      validateCurrent(false)
      return
    }

    const acknowledgementSequence = textHistory.get(value)
    if (
      acknowledgementSequence !== undefined &&
      (acknowledgementSequence < latestLocalSequence ||
        acknowledgementSequence < latestAcknowledgedSequence)
    ) {
      return
    }
    if (acknowledgementSequence !== undefined) {
      latestAcknowledgedSequence = Math.max(
        latestAcknowledgedSequence,
        acknowledgementSequence,
      )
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
    aria-label="userData JSON editor"
  >
    <label
      class="json-label"
      :for="editorId"
    >JSON document</label>
    <textarea
      :id="editorId"
      v-model="text"
      class="json-editor"
      data-testid="json-editor"
      rows="18"
      spellcheck="false"
      aria-label="userData JSON"
      :aria-invalid="issues.some((issue) => issue.severity === 'error')"
      :aria-describedby="issues.length > 0 ? issueListId : undefined"
      :disabled="readonly"
      @input="handleInput"
    />

    <ul
      v-if="issues.length > 0"
      :id="issueListId"
      class="issue-list"
      aria-label="JSON issues"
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
  display: grid;
  gap: 0.45rem;
}

.json-label {
  color: #8fa5b6;
  font-size: 0.68rem;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.json-editor {
  width: 100%;
  box-sizing: border-box;
  padding: 0.75rem;
  resize: vertical;
  border: 1px solid #365063;
  border-radius: 2px;
  background: #091116;
  color: #d9e7ef;
  caret-color: #35c7d7;
  font: 0.78rem/1.55 "IBM Plex Mono", monospace;
  tab-size: 2;
}

.json-editor:focus {
  border-color: #35c7d7;
  outline: 2px solid rgb(53 199 215 / 20%);
  outline-offset: 1px;
}

.json-editor[aria-invalid="true"] {
  border-color: #ee6b69;
}

.issue-list {
  display: grid;
  gap: 0.25rem;
  margin: 0;
  padding: 0.55rem 0.7rem 0.55rem 1.6rem;
  border-left: 2px solid #ee6b69;
  background: #211417;
  font-size: 0.72rem;
}

.issue-list code {
  margin-right: 0.35rem;
  color: #c5afda;
}

.issue-error {
  color: #ff8e8c;
}

.issue-warning {
  color: #e4b75c;
}
</style>
