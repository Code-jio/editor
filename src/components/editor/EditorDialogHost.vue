<script lang="ts">
import {
  nextTick,
  shallowRef,
  type ShallowRef,
} from 'vue'

import type {
  DraftConfirmationContext,
  DraftResolution,
  EditorWarning,
  ModelId,
} from '@/types/editor'
import type { ConfirmationGateway } from '@/types/ports'
import type {
  ImportUnitRequest,
  ResolveImportUnit,
  SourceUnit,
} from '@/types/modelUnits'

const sourceUnitOptions: readonly {
  value: SourceUnit
  label: string
  metersPerUnit: number
}[] = [
  { value: 'mm', label: '毫米 (mm)', metersPerUnit: 0.001 },
  { value: 'cm', label: '厘米 (cm)', metersPerUnit: 0.01 },
  { value: 'm', label: '米 (m)', metersPerUnit: 1 },
  { value: 'in', label: '英寸 (in)', metersPerUnit: 0.0254 },
  { value: 'ft', label: '英尺 (ft)', metersPerUnit: 0.3048 },
  { value: 'um', label: '微米 (µm)', metersPerUnit: 0.000001 },
  { value: 'km', label: '千米 (km)', metersPerUnit: 1000 },
]

interface DialogRequestBase {
  trigger: HTMLElement | null
}

export interface DraftDialogRequest extends DialogRequestBase {
  kind: 'draft'
  context: DraftConfirmationContext
  resolve: (resolution: DraftResolution) => void
}

export interface DirtyDialogRequest extends DialogRequestBase {
  kind: 'dirty'
  modelIds: readonly ModelId[]
  resolve: (accepted: boolean) => void
}

export interface WarningDialogRequest extends DialogRequestBase {
  kind: 'warnings'
  warnings: readonly EditorWarning[]
  resolve: (accepted: boolean) => void
}

export interface ImportUnitDialogRequest extends DialogRequestBase {
  kind: 'import-unit'
  context: ImportUnitRequest
  resolve: (unit: SourceUnit | null) => void
}

export type EditorDialogRequest =
  | DraftDialogRequest
  | DirtyDialogRequest
  | WarningDialogRequest
  | ImportUnitDialogRequest

export interface EditorDialogController {
  current: ShallowRef<EditorDialogRequest | null>
  gateway: ConfirmationGateway
  resolveImportUnit: ResolveImportUnit
  settleImportUnit(unit: SourceUnit, applyToBatch?: boolean): void
  resetImportUnits(): void
  settle(value: DraftResolution | boolean): void
  cancelCurrent(): void
  restoreFocus(): void
  dispose(): void
}

export function createEditorDialogController(): EditorDialogController {
  const current = shallowRef<EditorDialogRequest | null>(null)
  const pending: EditorDialogRequest[] = []
  const batchUnits = new Map<string, SourceUnit>()
  let disposed = false
  let restoreTarget: HTMLElement | null = null
  let lastExternalFocus: HTMLElement | null = null

  function isExternalFocusTarget(
    target: EventTarget | null,
  ): target is HTMLElement {
    return (
      target instanceof HTMLElement
      && target !== document.body
      && target !== document.documentElement
      && target.closest('.editor-confirmation-dialog') === null
    )
  }

  function rememberExternalFocus(event: FocusEvent): void {
    if (isExternalFocusTarget(event.target)) {
      lastExternalFocus = event.target
    }
  }

  function activeTrigger(): HTMLElement | null {
    return isExternalFocusTarget(document.activeElement)
      ? document.activeElement
      : lastExternalFocus
  }

  document.addEventListener('focusin', rememberExternalFocus)

  function activateNext(): void {
    if (
      disposed
      || current.value !== null
      || pending.length === 0
    ) {
      return
    }

    while (pending.length > 0) {
      const request = pending.shift()!
      const cached = request.kind === 'import-unit'
        && request.context.batchId !== undefined
        ? batchUnits.get(request.context.batchId)
        : undefined
      if (request.kind === 'import-unit' && cached !== undefined) {
        request.resolve(cached)
      } else {
        current.value = request
        return
      }
    }
  }

  function cancelRequest(request: EditorDialogRequest): void {
    if (request.kind === 'draft') {
      request.resolve('cancel')
    } else if (request.kind === 'import-unit') {
      request.resolve(null)
    } else {
      request.resolve(false)
    }
  }

  function enqueue(request: EditorDialogRequest): void {
    if (disposed) {
      cancelRequest(request)
      return
    }

    pending.push(request)
    activateNext()
  }

  function settle(value: DraftResolution | boolean): void {
    const request = current.value

    if (request === null) {
      return
    }

    current.value = null
    restoreTarget = request.trigger

    if (request.kind === 'draft') {
      request.resolve(
        typeof value === 'boolean' ? 'cancel' : value,
      )
    } else if (request.kind === 'import-unit') {
      request.resolve(null)
    } else {
      request.resolve(typeof value === 'boolean' ? value : false)
    }

    void nextTick(activateNext)
  }

  function settleImportUnit(unit: SourceUnit, applyToBatch = false): void {
    const request = current.value
    if (
      request?.kind !== 'import-unit'
      || !sourceUnitOptions.some((option) => option.value === unit)
    ) {
      return
    }

    current.value = null
    restoreTarget = request.trigger
    if (applyToBatch && request.context.batchId !== undefined) {
      batchUnits.set(request.context.batchId, unit)
    }
    request.resolve(unit)
    void nextTick(activateNext)
  }

  function removeImportRequest(request: ImportUnitDialogRequest): void {
    if (current.value === request) {
      current.value = null
      restoreTarget = request.trigger
    } else {
      const index = pending.indexOf(request)
      if (index < 0) {
        return
      }
      pending.splice(index, 1)
    }
    request.resolve(null)
    void nextTick(activateNext)
  }

  const resolveImportUnit: ResolveImportUnit = (context, signal) => {
    if (disposed || signal?.aborted) {
      return Promise.resolve(null)
    }
    const cached = context.batchId === undefined
      ? undefined
      : batchUnits.get(context.batchId)
    if (cached !== undefined) {
      return Promise.resolve(cached)
    }

    return new Promise<SourceUnit | null>((resolve) => {
      let settled = false
      const request: ImportUnitDialogRequest = {
        kind: 'import-unit',
        context: {
          ...context,
          dimensions: [...context.dimensions],
        },
        trigger: activeTrigger(),
        resolve(unit) {
          if (settled) {
            return
          }
          settled = true
          signal?.removeEventListener('abort', abort)
          resolve(unit)
        },
      }
      const abort = (): void => removeImportRequest(request)
      signal?.addEventListener('abort', abort, { once: true })
      enqueue(request)
    })
  }

  function resetImportUnits(): void {
    batchUnits.clear()
    const requests = [current.value, ...pending]
    for (const request of requests) {
      if (request?.kind === 'import-unit') {
        removeImportRequest(request)
      }
    }
  }

  function cancelCurrent(): void {
    const request = current.value

    if (request === null) {
      return
    }

    settle(request.kind === 'draft' ? 'cancel' : false)
  }

  function restoreFocus(): void {
    if (current.value !== null || pending.length > 0) {
      return
    }

    const target = restoreTarget
    restoreTarget = null
    target?.focus()
  }

  function dispose(): void {
    if (disposed) {
      return
    }

    disposed = true
    batchUnits.clear()
    document.removeEventListener('focusin', rememberExternalFocus)
    const active = current.value
    current.value = null

    if (active !== null) {
      restoreTarget = active.trigger
      cancelRequest(active)
    }

    for (const request of pending.splice(0)) {
      cancelRequest(request)
    }
  }

  const gateway: ConfirmationGateway = {
    resolveDraft(context) {
      return new Promise<DraftResolution>((resolve) => {
        enqueue({
          kind: 'draft',
          context: structuredClone(context),
          trigger: activeTrigger(),
          resolve,
        })
      })
    },

    confirmDiscardDirtyModels(modelIds) {
      return new Promise<boolean>((resolve) => {
        enqueue({
          kind: 'dirty',
          modelIds: [...modelIds],
          trigger: activeTrigger(),
          resolve,
        })
      })
    },

    confirmExportWarnings(warnings) {
      return new Promise<boolean>((resolve) => {
        enqueue({
          kind: 'warnings',
          warnings: warnings.map((warning) => ({ ...warning })),
          trigger: activeTrigger(),
          resolve,
        })
      })
    },
  }

  return {
    current,
    gateway,
    resolveImportUnit,
    settleImportUnit,
    resetImportUnits,
    settle,
    cancelCurrent,
    restoreFocus,
    dispose,
  }
}
</script>

<script setup lang="ts">
import { ElDialog } from 'element-plus'
import {
  computed,
  onBeforeUnmount,
  ref,
  useId,
  watch,
} from 'vue'

const props = defineProps<{
  controller?: EditorDialogController
}>()

const ownedController =
  props.controller === undefined
    ? createEditorDialogController()
    : null
const controller = props.controller ?? ownedController!
const current = controller.current
const importUnit = ref<SourceUnit | ''>('')
const applyUnitToBatch = ref(false)
const unitSelectId = `${useId()}-source-unit`
const unitDimensionsId = `${useId()}-unit-dimensions`

watch(current, () => {
  importUnit.value = ''
  applyUnitToBatch.value = false
})

const importDimensions = computed(() => {
  const request = current.value
  const option = sourceUnitOptions.find((candidate) => candidate.value === importUnit.value)
  if (request?.kind !== 'import-unit' || option === undefined) {
    return null
  }
  return request.context.dimensions
    .map((value) => Number((value * option.metersPerUnit).toPrecision(6)).toLocaleString('zh-CN', {
      maximumSignificantDigits: 6,
    }))
    .join(' × ')
})

function confirmImportUnit(): void {
  if (importUnit.value !== '') {
    controller.settleImportUnit(importUnit.value, applyUnitToBatch.value)
  }
}

const dialogTitle = computed(() => {
  switch (current.value?.kind) {
    case 'draft':
      return '处理未应用的 userData 修改'
    case 'dirty':
      return '放弃未导出的修改'
    case 'warnings':
      return '导出兼容性警告'
    case 'import-unit':
      return '确认模型单位'
    default:
      return '确认操作'
  }
})

const draftReason = computed(() => {
  const request = current.value

  if (request?.kind !== 'draft') {
    return ''
  }

  switch (request.context.reason.kind) {
    case 'history':
      return '撤销或重做前，需要处理当前对象尚未应用的修改。'
    case 'selection':
      return '切换对象前，需要处理当前对象尚未应用的修改。'
    case 'export':
      return '导出前，需要处理当前对象尚未应用的修改。'
    case 'remove-model':
      return '移除模型前，需要处理当前对象尚未应用的修改。'
    case 'clear-workspace':
      return '清空工作区前，需要处理当前对象尚未应用的修改。'
    case 'switch-editor-mode':
      return '切换编辑模式前，需要处理当前无效或尚未应用的内容。'
  }
})

function beforeClose(done: () => void): void {
  controller.cancelCurrent()
  done()
}

onBeforeUnmount(() => {
  ownedController?.dispose()
})

defineExpose({
  gateway: controller.gateway,
  controller,
})
</script>

<template>
  <ElDialog
    :model-value="current !== null"
    class="editor-confirmation-dialog"
    :title="dialogTitle"
    width="min(520px, calc(100vw - 32px))"
    :close-on-click-modal="false"
    :close-on-press-escape="true"
    :destroy-on-close="false"
    :before-close="beforeClose"
    append-to-body
    @closed="controller.restoreFocus()"
  >
    <section
      v-if="current?.kind === 'import-unit'"
      class="import-unit-dialog"
      aria-label="确认模型单位"
    >
      <p
        class="import-unit-dialog__file"
        :title="current.context.fileName"
      >
        {{ current.context.fileName }}
      </p>
      <p class="import-unit-dialog__note">
        文件未提供明确单位，请选择建模时使用的单位。
      </p>
      <label :for="unitSelectId">源单位</label>
      <select
        :id="unitSelectId"
        v-model="importUnit"
        :aria-describedby="unitDimensionsId"
      >
        <option
          value=""
          disabled
        >
          请选择源单位
        </option>
        <option
          v-for="option in sourceUnitOptions"
          :key="option.value"
          :value="option.value"
        >
          {{ option.label }}
        </option>
      </select>
      <div
        :id="unitDimensionsId"
        class="import-unit-dialog__dimensions"
        aria-live="polite"
      >
        <span>加载后尺寸 · X × Y × Z</span>
        <strong v-if="importDimensions !== null">{{ importDimensions }} m</strong>
        <span v-else>选择单位后预览</span>
      </div>
      <label
        v-if="current.context.batchId !== undefined"
        class="import-unit-dialog__batch"
      >
        <input
          v-model="applyUnitToBatch"
          type="checkbox"
        >
        此批次其余文件使用相同单位
      </label>
    </section>

    <section
      v-else-if="current?.kind === 'draft'"
      aria-label="处理未应用的 userData 修改"
    >
      <p>{{ draftReason }}</p>
      <p class="editor-confirmation-dialog__note">
        “应用”会先校验并写入对象；“放弃修改”恢复当前基线；关闭对话框会安全取消操作。
      </p>
    </section>

    <section
      v-else-if="current?.kind === 'dirty'"
      aria-label="放弃未导出的修改"
    >
      <p>
        {{ current.modelIds.length }} 个模型包含尚未导出的修改。
        继续后这些修改无法从本次工作区操作中恢复。
      </p>
    </section>

    <section
      v-else-if="current?.kind === 'warnings'"
      aria-label="导出兼容性警告"
    >
      <p>GLB 可以生成，但以下内容可能无法被完整还原：</p>
      <ul class="editor-confirmation-dialog__warnings">
        <li
          v-for="(warning, index) in current.warnings"
          :key="`${warning.code}:${index}`"
        >
          <strong>{{ warning.code }}</strong>
          <span>{{ warning.message }}</span>
        </li>
      </ul>
    </section>

    <template #footer>
      <div
        v-if="current?.kind === 'import-unit'"
        class="editor-confirmation-dialog__actions"
      >
        <button
          type="button"
          @click="controller.cancelCurrent()"
        >
          跳过此文件
        </button>
        <button
          type="button"
          class="is-primary"
          :disabled="importUnit === ''"
          @click="confirmImportUnit"
        >
          按此单位加载
        </button>
      </div>

      <div
        v-else-if="current?.kind === 'draft'"
        class="editor-confirmation-dialog__actions"
      >
        <button
          type="button"
          @click="controller.cancelCurrent()"
        >
          取消
        </button>
        <button
          type="button"
          class="is-danger"
          @click="controller.settle('discard')"
        >
          放弃修改
        </button>
        <button
          type="button"
          class="is-primary"
          @click="controller.settle('apply')"
        >
          应用
        </button>
      </div>

      <div
        v-else-if="current?.kind === 'dirty'"
        class="editor-confirmation-dialog__actions"
      >
        <button
          type="button"
          @click="controller.settle(false)"
        >
          保留并取消
        </button>
        <button
          type="button"
          class="is-danger"
          @click="controller.settle(true)"
        >
          放弃并继续
        </button>
      </div>

      <div
        v-else-if="current?.kind === 'warnings'"
        class="editor-confirmation-dialog__actions"
      >
        <button
          type="button"
          @click="controller.settle(false)"
        >
          取消导出
        </button>
        <button
          type="button"
          class="is-primary"
          @click="controller.settle(true)"
        >
          仍然导出
        </button>
      </div>
    </template>
  </ElDialog>
</template>

<style scoped>
.import-unit-dialog {
  display: grid;
  gap: 12px;
  color: var(--editor-text);
  font: 13px/1.6 "IBM Plex Sans", sans-serif;
}

.import-unit-dialog p {
  margin: 0;
}

.import-unit-dialog__file {
  overflow-wrap: anywhere;
  font-weight: 500;
}

.import-unit-dialog__note {
  color: var(--editor-text-muted);
  font-size: 12px;
}

.import-unit-dialog select {
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid var(--editor-border-strong);
  border-radius: 5px;
  background: var(--editor-panel);
  color: var(--editor-text);
  font: inherit;
}

.import-unit-dialog select:focus-visible,
.import-unit-dialog input:focus-visible {
  outline: 2px solid var(--editor-focus);
  outline-offset: 2px;
}

.import-unit-dialog__dimensions {
  display: grid;
  gap: 4px;
  padding: 12px;
  border: 1px solid var(--editor-border);
  border-radius: 6px;
  background: var(--editor-bg);
  color: var(--editor-text-muted);
  font-size: 12px;
}

.import-unit-dialog__dimensions strong {
  color: var(--editor-text);
  font: 13px/1.6 "IBM Plex Mono", monospace;
  overflow-wrap: anywhere;
}

.import-unit-dialog__batch {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.import-unit-dialog input {
  accent-color: var(--editor-accent);
}

.editor-confirmation-dialog__actions button:disabled {
  border-color: var(--editor-border);
  background: var(--editor-panel-raised);
  color: var(--editor-text-muted);
  cursor: not-allowed;
}
</style>
