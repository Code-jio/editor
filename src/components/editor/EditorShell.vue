<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
} from 'vue'

import '@/styles/editor.css'

import type { EditorLayoutState } from '@/stores/editorStore'
import type { FeedbackMessage } from '@/types/editor'

import ModelDropOverlay from './ModelDropOverlay.vue'

type Sidebar = 'tree' | 'inspector'
type Resizer = 'left' | 'right'

const LEFT_MIN = 240
const LEFT_MAX = 460
const LEFT_DEFAULT = 300
const RIGHT_MIN = 320
const RIGHT_MAX = 560
const RIGHT_DEFAULT = 380
const COMPACT_WIDTH = 1024
const MINIMUM_WIDTH = 800

const props = withDefaults(
  defineProps<{
    layout: EditorLayoutState
    canAddBatch: boolean
    hasModels: boolean
    viewportBlocked?: boolean
    loading?: boolean
    viewportWidth?: number
    busy?: boolean
    busyLabel?: string
    feedback?: readonly FeedbackMessage[]
  }>(),
  {
    viewportWidth: undefined,
    viewportBlocked: false,
    loading: false,
    busy: false,
    busyLabel: '正在处理',
    feedback: () => [],
  },
)

const emit = defineEmits<{
  'update:layout': [layout: EditorLayoutState]
  'add-files': [files: File[]]
  'dismiss-feedback': [feedbackId: string]
}>()

const measuredViewportWidth = ref(
  typeof window === 'undefined' ? 1280 : window.innerWidth,
)
const activeSidebar = ref<Sidebar>('tree')
const dragDepth = ref(0)
const dragActive = computed(
  () => dragDepth.value > 0 && props.canAddBatch,
)
const effectiveViewportWidth = computed(
  () => props.viewportWidth ?? measuredViewportWidth.value,
)
const compact = computed(
  () => effectiveViewportWidth.value < COMPACT_WIDTH,
)
const tooNarrow = computed(
  () => effectiveViewportWidth.value < MINIMUM_WIDTH,
)
const shellStyle = computed(() => ({
  '--left-panel-width': `${props.layout.leftPanelWidth}px`,
  '--right-panel-width': `${props.layout.rightPanelWidth}px`,
}))

let activePointerCleanup: (() => void) | undefined

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

function updateWindowWidth(): void {
  measuredViewportWidth.value = window.innerWidth
}

function emitLayout(
  patch: Partial<EditorLayoutState>,
): void {
  emit('update:layout', {
    ...props.layout,
    ...patch,
  })
}

function resizeByKeyboard(
  side: Resizer,
  event: KeyboardEvent,
): void {
  const step = event.shiftKey ? 40 : 10
  let delta: number

  if (event.key === 'ArrowLeft') {
    delta = side === 'left' ? -step : step
  } else if (event.key === 'ArrowRight') {
    delta = side === 'left' ? step : -step
  } else if (event.key === 'Home') {
    emitLayout({
      [side === 'left' ? 'leftPanelWidth' : 'rightPanelWidth']:
        side === 'left' ? LEFT_MIN : RIGHT_MIN,
    })
    event.preventDefault()
    return
  } else if (event.key === 'End') {
    emitLayout({
      [side === 'left' ? 'leftPanelWidth' : 'rightPanelWidth']:
        side === 'left' ? LEFT_MAX : RIGHT_MAX,
    })
    event.preventDefault()
    return
  } else {
    return
  }

  const current =
    side === 'left'
      ? props.layout.leftPanelWidth
      : props.layout.rightPanelWidth
  const next =
    side === 'left'
      ? clamp(current + delta, LEFT_MIN, LEFT_MAX)
      : clamp(current + delta, RIGHT_MIN, RIGHT_MAX)

  emitLayout({
    [side === 'left' ? 'leftPanelWidth' : 'rightPanelWidth']: next,
  })
  event.preventDefault()
}

function resetPanelWidth(side: Resizer): void {
  emitLayout(
    side === 'left'
      ? { leftPanelWidth: LEFT_DEFAULT }
      : { rightPanelWidth: RIGHT_DEFAULT },
  )
}

function beginPointerResize(
  side: Resizer,
  event: PointerEvent,
): void {
  if (event.button !== 0) {
    return
  }

  activePointerCleanup?.()

  const startX = event.clientX
  const startWidth =
    side === 'left'
      ? props.layout.leftPanelWidth
      : props.layout.rightPanelWidth

  const handleMove = (moveEvent: PointerEvent): void => {
    const rawDelta = moveEvent.clientX - startX
    const next =
      side === 'left'
        ? clamp(startWidth + rawDelta, LEFT_MIN, LEFT_MAX)
        : clamp(startWidth - rawDelta, RIGHT_MIN, RIGHT_MAX)

    emitLayout({
      [side === 'left' ? 'leftPanelWidth' : 'rightPanelWidth']: next,
    })
  }

  const finish = (): void => {
    window.removeEventListener('pointermove', handleMove)
    window.removeEventListener('pointerup', finish)
    window.removeEventListener('pointercancel', finish)
    activePointerCleanup = undefined
  }

  window.addEventListener('pointermove', handleMove)
  window.addEventListener('pointerup', finish)
  window.addEventListener('pointercancel', finish)
  activePointerCleanup = finish
  event.preventDefault()
}

function hasFilePayload(event: DragEvent): boolean {
  const types = event.dataTransfer?.types

  return (
    (types !== undefined && Array.from(types).includes('Files'))
    || (event.dataTransfer?.files.length ?? 0) > 0
  )
}

function handleDragEnter(event: DragEvent): void {
  if (!props.canAddBatch || !hasFilePayload(event)) {
    return
  }

  dragDepth.value += 1
}

function handleDragLeave(): void {
  dragDepth.value = Math.max(0, dragDepth.value - 1)
}

function handleDrop(event: DragEvent): void {
  dragDepth.value = 0

  if (!props.canAddBatch) {
    return
  }

  if (
    event.composedPath().some(
      (target) =>
        target instanceof Element
        && target.classList.contains('model-viewport'),
    )
  ) {
    return
  }

  const files = Array.from(event.dataTransfer?.files ?? [])

  if (files.length > 0) {
    emit('add-files', files)
  }
}

onMounted(() => {
  window.addEventListener('resize', updateWindowWidth)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', updateWindowWidth)
  activePointerCleanup?.()
})
</script>

<template>
  <div
    class="editor-shell"
    :class="{
      'editor-shell--compact': compact,
      'editor-shell--too-narrow': tooNarrow,
      'editor-shell--queue-open': layout.queueTrayOpen,
    }"
    :style="shellStyle"
    @dragenter.prevent="handleDragEnter"
    @dragover.prevent
    @dragleave.prevent="handleDragLeave"
    @drop.prevent="handleDrop"
  >
    <slot
      v-if="!tooNarrow"
      name="toolbar"
    />

    <aside
      v-if="!tooNarrow && feedback.length > 0"
      class="editor-shell__feedback"
      aria-label="工作区消息"
    >
      <article
        v-for="message in feedback"
        :key="message.id"
        :class="`is-${message.level}`"
        :role="message.level === 'error' ? 'alert' : 'status'"
      >
        <span>
          <strong>{{ message.title }}</strong>
          <small v-if="message.detail">{{ message.detail }}</small>
        </span>
        <button
          type="button"
          :aria-label="`关闭消息：${message.title}`"
          @click="emit('dismiss-feedback', message.id)"
        >
          ×
        </button>
      </article>
    </aside>

    <div
      v-if="compact && !tooNarrow"
      class="editor-shell__sidebar-switcher"
      role="group"
      aria-label="侧栏面板"
    >
      <button
        name="show-tree"
        type="button"
        :aria-pressed="activeSidebar === 'tree'"
        @click="activeSidebar = 'tree'"
      >
        场景树
      </button>
      <button
        name="show-inspector"
        type="button"
        :aria-pressed="activeSidebar === 'inspector'"
        @click="activeSidebar = 'inspector'"
      >
        userData
      </button>
    </div>

    <div
      v-if="tooNarrow"
      class="editor-shell__width-warning"
      role="alert"
    >
      <strong>需要更宽的桌面窗口</strong>
      <span>请扩大浏览器窗口至至少 800px，以安全编辑模型层级和元数据。</span>
    </div>

    <div
      v-if="!tooNarrow"
      class="editor-shell__workbench"
    >
      <aside
        v-if="!compact || activeSidebar === 'tree'"
        class="editor-shell__panel editor-shell__panel--left"
        aria-label="场景树面板"
      >
        <slot name="tree" />
      </aside>

      <div
        v-if="!compact"
        class="editor-shell__resizer"
        role="separator"
        tabindex="0"
        aria-label="调整场景树宽度"
        aria-orientation="vertical"
        :aria-valuemin="LEFT_MIN"
        :aria-valuemax="LEFT_MAX"
        :aria-valuenow="layout.leftPanelWidth"
        @keydown="resizeByKeyboard('left', $event)"
        @pointerdown="beginPointerResize('left', $event)"
        @dblclick="resetPanelWidth('left')"
      />

      <main
        class="editor-shell__viewport"
        aria-label="三维模型视口"
      >
        <slot name="viewport" />
        <ModelDropOverlay
          v-if="!viewportBlocked && !loading"
          :active="dragActive"
          :disabled="!canAddBatch"
          :has-models="hasModels"
          @add-files="emit('add-files', $event)"
        />
      </main>

      <div
        v-if="!compact"
        class="editor-shell__resizer"
        role="separator"
        tabindex="0"
        aria-label="调整 userData 面板宽度"
        aria-orientation="vertical"
        :aria-valuemin="RIGHT_MIN"
        :aria-valuemax="RIGHT_MAX"
        :aria-valuenow="layout.rightPanelWidth"
        @keydown="resizeByKeyboard('right', $event)"
        @pointerdown="beginPointerResize('right', $event)"
        @dblclick="resetPanelWidth('right')"
      />

      <aside
        v-if="!compact || activeSidebar === 'inspector'"
        class="editor-shell__panel editor-shell__panel--right"
        aria-label="userData 检查器"
      >
        <slot name="inspector" />
      </aside>
    </div>

    <div
      v-if="!tooNarrow"
      class="editor-shell__queue"
    >
      <slot name="queue" />
    </div>

    <slot
      v-if="!tooNarrow"
      name="status"
    />
    <slot name="dialogs" />

    <div
      v-if="!tooNarrow && busy"
      class="editor-shell__busy"
      role="status"
      aria-live="polite"
      data-interaction-blocking="false"
    >
      <span aria-hidden="true" />
      {{ busyLabel }}
    </div>
  </div>
</template>
