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

export type EditorDialogRequest =
  | DraftDialogRequest
  | DirtyDialogRequest
  | WarningDialogRequest

export interface EditorDialogController {
  current: ShallowRef<EditorDialogRequest | null>
  gateway: ConfirmationGateway
  settle(value: DraftResolution | boolean): void
  cancelCurrent(): void
  restoreFocus(): void
  dispose(): void
}

export function createEditorDialogController(): EditorDialogController {
  const current = shallowRef<EditorDialogRequest | null>(null)
  const pending: EditorDialogRequest[] = []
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

    current.value = pending.shift() ?? null
  }

  function enqueue(request: EditorDialogRequest): void {
    if (disposed) {
      if (request.kind === 'draft') {
        request.resolve('cancel')
      } else {
        request.resolve(false)
      }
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
    } else {
      request.resolve(typeof value === 'boolean' ? value : false)
    }

    void nextTick(activateNext)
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
    document.removeEventListener('focusin', rememberExternalFocus)
    const active = current.value
    current.value = null

    if (active?.kind === 'draft') {
      active.resolve('cancel')
    } else {
      active?.resolve(false)
    }

    for (const request of pending.splice(0)) {
      if (request.kind === 'draft') {
        request.resolve('cancel')
      } else {
        request.resolve(false)
      }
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

const dialogTitle = computed(() => {
  switch (current.value?.kind) {
    case 'draft':
      return '处理未应用的 userData 修改'
    case 'dirty':
      return '放弃未导出的修改'
    case 'warnings':
      return '导出兼容性警告'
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
      v-if="current?.kind === 'draft'"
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
        v-if="current?.kind === 'draft'"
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
