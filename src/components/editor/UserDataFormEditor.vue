<script setup lang="ts">
import { ref, useId, watch } from 'vue'

import type {
  UserDataValidationCode,
  UserDataValidationIssue,
} from '@/types/errors'
import type { UserDataEditStamp } from '@/types/editor'
import type { JsonObject, JsonValue } from '@/types/json'
import {
  contentFingerprint,
  recordBoundedFingerprint,
} from '@/utils/contentFingerprint'
import { userDataCodec } from '@/utils/userDataCodec'

type FieldKind = 'string' | 'number' | 'boolean' | 'null' | 'json'

interface FieldRow {
  id: string
  key: string
  kind: FieldKind
  text: string
  booleanValue: boolean
  containerKind: 'array' | 'object' | null
  error: string | null
}

const props = withDefaults(
  defineProps<{
    modelValue: JsonObject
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
  change: [value: JsonObject, stamp: UserDataEditStamp]
  'validation-change': [
    issues: UserDataValidationIssue[],
    stamp?: UserDataEditStamp,
  ]
}>()

const componentId = useId()
let rowSequence = 0
let activeSelectionKey = props.selectionKey
let activeResetGeneration = props.resetGeneration
let activeSyncRevision = props.syncRevision
let localSequence = 0
let latestLocalSequence = 0
let latestAcknowledgedSequence = 0
let revisionSealed = false
const signatureHistory = new Map<string, number>()

function resetAcknowledgementHistory(
  syncRevision: number,
  sealRevision = false,
): void {
  activeSyncRevision = syncRevision
  localSequence = 0
  latestLocalSequence = 0
  latestAcknowledgedSequence = 0
  revisionSealed = sealRevision
  signatureHistory.clear()
}

function nextLocalStamp(): UserDataEditStamp {
  localSequence += 1
  latestLocalSequence = localSequence
  revisionSealed = false
  return {
    draftRevision: activeSyncRevision,
    sequence: localSequence,
  }
}

function recordLocalSignature(
  signature: string,
  stamp = nextLocalStamp(),
): UserDataEditStamp {
  recordBoundedFingerprint(signatureHistory, signature, stamp.sequence)
  return stamp
}

function shouldAcceptSynchronizedValue(
  signature: string,
  syncRevision: number,
): boolean {
  if (syncRevision < activeSyncRevision) {
    return false
  }

  if (syncRevision > activeSyncRevision) {
    resetAcknowledgementHistory(syncRevision, true)
    return true
  }

  if (signatureHistory.size > 0) {
    const acknowledgementSequence = signatureHistory.get(
      contentFingerprint(signature),
    )

    if (
      acknowledgementSequence === undefined ||
      acknowledgementSequence < latestLocalSequence ||
      acknowledgementSequence < latestAcknowledgedSequence
    ) {
      return false
    }

    latestAcknowledgedSequence = acknowledgementSequence
    signatureHistory.clear()
    revisionSealed = true
    return true
  }

  return !revisionSealed
}

function nextRowId(): string {
  rowSequence += 1
  return `${componentId}-user-data-field-${rowSequence}`
}

function kindOf(value: JsonValue): FieldKind {
  if (value === null) {
    return 'null'
  }
  if (Array.isArray(value) || typeof value === 'object') {
    return 'json'
  }
  return typeof value as 'string' | 'number' | 'boolean'
}

function rowFromValue(
  key: string,
  value: JsonValue,
  existingId?: string,
): FieldRow {
  const kind = kindOf(value)
  return {
    id: existingId ?? nextRowId(),
    key,
    kind,
    text:
      kind === 'json'
        ? JSON.stringify(value, null, 2)
        : kind === 'null' || kind === 'boolean'
          ? ''
          : String(value),
    booleanValue: kind === 'boolean' ? value === true : false,
    containerKind:
      kind === 'json' ? (Array.isArray(value) ? 'array' : 'object') : null,
    error: null,
  }
}

function normalizeOrEmpty(value: unknown): JsonObject {
  try {
    return userDataCodec.normalize(value)
  } catch {
    return {}
  }
}

function rowsFromValue(
  value: JsonObject,
  existing: readonly FieldRow[] = [],
): FieldRow[] {
  const normalized = normalizeOrEmpty(value)
  const idsByKey = new Map(existing.map((row) => [row.key, row.id]))
  return Object.entries(normalized).map(([key, fieldValue]) =>
    rowFromValue(key, fieldValue, idsByKey.get(key)),
  )
}

const rows = ref<FieldRow[]>(rowsFromValue(props.modelValue))
const issues = ref<UserDataValidationIssue[]>([])

function issue(
  path: string,
  message: string,
  code: UserDataValidationCode = 'UNSUPPORTED_TYPE',
): UserDataValidationIssue {
  return {
    path,
    code,
    severity: 'error',
    message,
  }
}

function markRowError(row: FieldRow, message: string): void {
  row.error = row.error ?? message
}

function emitIssues(
  nextIssues: UserDataValidationIssue[],
  stamp?: UserDataEditStamp,
): void {
  issues.value = nextIssues
  emit('validation-change', nextIssues, stamp)
}

function parseRowValue(
  row: FieldRow,
  nextIssues: UserDataValidationIssue[],
): unknown {
  if (row.kind === 'string') {
    return row.text
  }
  if (row.kind === 'boolean') {
    return row.booleanValue
  }
  if (row.kind === 'null') {
    return null
  }
  if (row.kind === 'number') {
    const numericValue = Number(row.text)
    if (row.text.trim() === '' || !Number.isFinite(numericValue)) {
      const message = '请输入有效的有限数值。'
      markRowError(row, message)
      nextIssues.push(issue(`$.${row.key}`, message, 'NON_FINITE_NUMBER'))
      return undefined
    }
    return Object.is(numericValue, -0) ? 0 : numericValue
  }

  try {
    const parsed = JSON.parse(row.text) as unknown
    const isContainer =
      parsed !== null &&
      typeof parsed === 'object' &&
      (Array.isArray(parsed) || Object.getPrototypeOf(parsed) === Object.prototype)
    if (!isContainer) {
      throw new TypeError('字段值必须是 JSON 数组或对象。')
    }
    row.containerKind = Array.isArray(parsed) ? 'array' : 'object'
    return parsed
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'JSON 格式无效。'
    const message = `JSON 字段值无效： ${detail}`
    markRowError(row, message)
    nextIssues.push(issue(`$.${row.key}`, message))
    return undefined
  }
}

function commitRows(): void {
  if (props.readonly) {
    return
  }

  const stamp = nextLocalStamp()

  for (const row of rows.value) {
    row.error = null
  }

  const nextIssues: UserDataValidationIssue[] = []
  const keyCounts = new Map<string, number>()

  for (const row of rows.value) {
    if (row.key.trim() === '') {
      const message = '字段名不能为空。'
      markRowError(row, message)
      nextIssues.push(issue('$', message))
      continue
    }
    keyCounts.set(row.key, (keyCounts.get(row.key) ?? 0) + 1)
  }

  for (const row of rows.value) {
    if ((keyCounts.get(row.key) ?? 0) > 1) {
      const message = '字段名不能重复。'
      markRowError(row, message)
      nextIssues.push(issue(`$.${row.key}`, message))
    }
  }

  const candidate = Object.create(null) as Record<string, unknown>
  for (const row of rows.value) {
    const value = parseRowValue(row, nextIssues)
    Object.defineProperty(candidate, row.key, {
      configurable: true,
      enumerable: true,
      value,
      writable: true,
    })
  }

  if (nextIssues.length > 0) {
    emitIssues(nextIssues, stamp)
    return
  }

  const codecIssues = userDataCodec.validate(candidate)
  for (const codecIssue of codecIssues) {
    const affectedRow = rows.value.find(
      (row) =>
        codecIssue.path.includes(`.${row.key}`) ||
        codecIssue.path.includes(`["${row.key}"]`),
    )
    if (affectedRow !== undefined && codecIssue.severity === 'error') {
      markRowError(affectedRow, codecIssue.message)
    }
  }
  emitIssues(codecIssues, stamp)

  if (codecIssues.some((codecIssue) => codecIssue.severity === 'error')) {
    return
  }

  const normalized = userDataCodec.normalize(candidate)
  const signature = JSON.stringify(normalized)
  recordLocalSignature(signature, stamp)
  emit('change', normalized, stamp)
}

function addField(): void {
  if (props.readonly) {
    return
  }
  let suffix = 1
  let key = 'field'
  const existingKeys = new Set(rows.value.map((row) => row.key))
  while (existingKeys.has(key)) {
    suffix += 1
    key = `field${suffix}`
  }
  rows.value.push(rowFromValue(key, ''))
  commitRows()
}

function deleteField(id: string): void {
  if (props.readonly) {
    return
  }
  rows.value = rows.value.filter((row) => row.id !== id)
  commitRows()
}

function changeKind(row: FieldRow): void {
  row.error = null
  if (row.kind === 'string') {
    row.text = ''
    row.containerKind = null
  } else if (row.kind === 'number') {
    row.text = '0'
    row.containerKind = null
  } else if (row.kind === 'boolean') {
    row.booleanValue = false
    row.containerKind = null
  } else if (row.kind === 'null') {
    row.text = ''
    row.containerKind = null
  } else {
    row.text = '{}'
    row.containerKind = null
  }
  commitRows()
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
    const normalized = normalizeOrEmpty(value)
    const signature = JSON.stringify(normalized)

    if (
      selectionKey !== activeSelectionKey ||
      resetGeneration !== activeResetGeneration
    ) {
      activeSelectionKey = selectionKey
      activeResetGeneration = resetGeneration
      resetAcknowledgementHistory(syncRevision, true)
      rows.value = rowsFromValue(normalized)
      emitIssues([])
      return
    }

    if (!shouldAcceptSynchronizedValue(signature, syncRevision)) {
      return
    }

    rows.value = rowsFromValue(normalized, rows.value)
    emitIssues([])
  },
  { deep: true },
)
</script>

<template>
  <section
    class="form-editor"
    data-testid="form-editor"
    aria-label="自定义属性表单"
  >
    <p
      v-if="rows.length === 0"
      class="empty-note"
    >
      还没有自定义属性。添加一个字段，记录对象的名称、分类或业务信息。
    </p>

    <div
      v-for="row in rows"
      :key="row.id"
      class="field-row"
      data-testid="field-row"
      :data-field-id="row.id"
    >
      <label class="field-control field-name">
        <span>字段名</span>
        <input
          v-model="row.key"
          data-testid="field-key"
          type="text"
          aria-label="字段名"
          autocomplete="off"
          :disabled="readonly"
          :aria-invalid="row.error !== null"
          @input="commitRows"
        >
      </label>

      <label class="field-control field-type">
        <span>类型</span>
        <select
          v-model="row.kind"
          :disabled="readonly"
          :aria-label="`类型：${row.key}`"
          @change="changeKind(row)"
        >
          <option value="string">文本</option>
          <option value="number">数值</option>
          <option value="boolean">布尔值</option>
          <option value="null">空值</option>
          <option value="json">JSON</option>
        </select>
      </label>

      <label
        v-if="row.kind === 'string'"
        class="field-control field-value"
      >
        <span>字段值</span>
        <input
          v-model="row.text"
          data-testid="scalar-string"
          type="text"
          :disabled="readonly"
          :aria-label="`字段值：${row.key}（文本）`"
          @input="commitRows"
        >
      </label>

      <label
        v-else-if="row.kind === 'number'"
        class="field-control field-value"
      >
        <span>字段值</span>
        <input
          v-model="row.text"
          data-testid="scalar-number"
          type="text"
          inputmode="decimal"
          :disabled="readonly"
          :aria-label="`字段值：${row.key}（数值）`"
          :aria-invalid="row.error !== null"
          @input="commitRows"
        >
      </label>

      <label
        v-else-if="row.kind === 'boolean'"
        class="field-control field-value boolean-value"
      >
        <input
          v-model="row.booleanValue"
          data-testid="scalar-boolean"
          type="checkbox"
          :disabled="readonly"
          :aria-label="`布尔值：${row.key}`"
          @change="commitRows"
        >
        <span>{{ row.booleanValue ? 'true' : 'false' }}</span>
      </label>

      <output
        v-else-if="row.kind === 'null'"
        class="null-value"
        data-testid="scalar-null"
        :aria-label="`空值：${row.key}`"
      >
        null
      </output>

      <label
        v-else
        class="field-control field-value json-value"
      >
        <span>JSON 字段值</span>
        <textarea
          v-model="row.text"
          data-testid="local-json"
          rows="3"
          spellcheck="false"
          :disabled="readonly"
          :aria-label="`JSON 字段值：${row.key}`"
          :aria-invalid="row.error !== null"
          @input="commitRows"
        />
      </label>

      <button
        class="delete-button"
        data-testid="delete-field"
        type="button"
        :disabled="readonly"
        :aria-label="`删除字段：${row.key}`"
        @click="deleteField(row.id)"
      >
        删除字段
      </button>

      <p
        v-if="row.error !== null"
        class="field-error"
        role="alert"
      >
        {{ row.error }}
      </p>
    </div>

    <button
      class="add-button"
      data-testid="add-field"
      aria-label="添加属性"
      type="button"
      :disabled="readonly"
      @click="addField"
    >
      <span aria-hidden="true">＋</span> 添加属性
    </button>

    <ul
      v-if="issues.length > 0"
      class="issue-list"
      aria-label="表单校验提示"
    >
      <li
        v-for="(validationIssue, index) in issues"
        :key="`${validationIssue.path}-${validationIssue.code}-${index}`"
        :class="`issue-${validationIssue.severity}`"
      >
        {{ validationIssue.message }}
      </li>
    </ul>
  </section>
</template>

<style scoped>
.form-editor {
  display: grid;
  gap: 14px;
}

.empty-note {
  margin: 0;
  padding: 16px;
  border: 1px dashed var(--editor-border-strong);
  border-radius: 6px;
  color: var(--editor-text-muted);
  font-size: 12px;
  line-height: 1.8;
}

.field-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 96px;
  gap: 12px 10px;
  align-items: end;
  padding: 14px;
  border: 1px solid var(--editor-border);
  border-radius: 7px;
  background: var(--editor-bg);
}

.field-control {
  display: grid;
  gap: 6px;
  min-width: 0;
  color: var(--editor-text-muted);
  font-size: 11px;
}

.field-control input, .field-control select, .field-control textarea {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  border: 1px solid var(--editor-border-strong);
  border-radius: 4px;
  background: var(--editor-panel);
  color: var(--editor-text);
  font: 12px/1.6 "IBM Plex Mono", monospace;
}

.field-control input, .field-control select {
  height: 34px;
  padding: 0 8px;
}

.field-control textarea {
  min-height: 84px;
  padding: 8px 10px;
  resize: vertical;
}

.field-control input:focus, .field-control select:focus, .field-control textarea:focus {
  border-color: var(--editor-accent);
  outline: 2px solid var(--editor-accent-soft);
  outline-offset: 1px;
}

.field-control [aria-invalid="true"] {
  border-color: var(--editor-danger);
}

.field-value, .null-value {
  grid-column: 1 / -1;
}

.boolean-value {
  grid-template-columns: auto 1fr;
  align-items: center;
  align-self: center;
  min-height: 34px;
  color: var(--editor-text);
}

.boolean-value input {
  width: 16px;
  height: 16px;
  accent-color: var(--editor-accent);
}

.null-value {
  align-self: center;
  padding: 8px 10px;
  border: 1px dashed var(--editor-border-strong);
  border-radius: 4px;
  color: var(--editor-text-muted);
  font: 12px "IBM Plex Mono", monospace;
}

.delete-button, .add-button {
  min-height: 30px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  cursor: pointer;
  font: 11px "IBM Plex Sans", sans-serif;
}

.delete-button {
  grid-column: 1 / -1;
  justify-self: end;
  padding: 4px 8px;
  color: var(--editor-text-muted);
}

.delete-button:hover:not(:disabled) {
  border-color: #edc8bd;
  background: #fbebe7;
  color: var(--editor-danger);
}

.add-button {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  width: 100%;
  min-height: 38px;
  padding: 7px 12px;
  border-color: var(--editor-border-strong);
  color: var(--editor-text);
  font-size: 12px;
}

.add-button span {
  color: var(--editor-accent);
  font-size: 16px;
}

.add-button:hover:not(:disabled) {
  border-color: var(--editor-accent);
  background: var(--editor-accent-soft);
  color: var(--editor-accent);
}

.delete-button:disabled, .add-button:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.field-error {
  grid-column: 1 / -1;
  margin: 0;
  color: var(--editor-danger);
  font-size: 11px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.issue-list {
  display: grid;
  gap: 5px;
  margin: 0;
  padding-left: 18px;
  font-size: 11px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.issue-error {
  color: var(--editor-danger);
}

.issue-warning {
  color: #7c6229;
}
</style>
