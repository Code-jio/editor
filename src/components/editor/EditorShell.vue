<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue'

import '@/styles/editor.css'

import type { EditorLayoutState } from '@/stores/editorStore'
import type { FeedbackMessage } from '@/types/editor'

import ModelDropOverlay from './ModelDropOverlay.vue'

type Sidebar = 'tree' | 'inspector'
type Resizer = 'left' | 'right' | 'compact'

const LEFT_MIN = 240
const LEFT_MAX = 460
const LEFT_DEFAULT = 300
const RIGHT_MIN = 320
const RIGHT_MAX = 560
const RIGHT_DEFAULT = 380
const COMPACT_WIDTH = 1024
const MINIMUM_WIDTH = 800
const VIEWPORT_MIN = 320
const RESIZER_WIDTH = 8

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
const compactPanelWidth = ref<number>()
const resizing = ref<Resizer>()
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
const desktopWidths = computed(() => {
  const left = clamp(props.layout.leftPanelWidth, LEFT_MIN, LEFT_MAX)
  const right = clamp(props.layout.rightPanelWidth, RIGHT_MIN, RIGHT_MAX)
  const budget = Math.max(LEFT_MIN + RIGHT_MIN, effectiveViewportWidth.value - VIEWPORT_MIN - RESIZER_WIDTH * 2)
  if (left + right <= budget) return { left, right }
  // Shrink the displayed widths proportionally, keeping the user's wide-window
  // preferences intact until they explicitly resize a panel again.
  const extra = left + right - LEFT_MIN - RIGHT_MIN
  const ratio = (budget - LEFT_MIN - RIGHT_MIN) / extra
  const fittedLeft = Math.floor(LEFT_MIN + (left - LEFT_MIN) * ratio)
  return { left: fittedLeft, right: budget - fittedLeft }
})
const compactMinimum = computed(() => activeSidebar.value === 'tree' ? LEFT_MIN : RIGHT_MIN)
const compactMaximum = computed(() => Math.max(compactMinimum.value, Math.min(
  activeSidebar.value === 'tree' ? LEFT_MAX : RIGHT_MAX,
  effectiveViewportWidth.value - VIEWPORT_MIN - RESIZER_WIDTH,
)))
const compactDefault = computed(() => clamp(
  Math.round(effectiveViewportWidth.value * 0.38), compactMinimum.value, compactMaximum.value,
))
const displayedCompactWidth = computed(() => clamp(
  compactPanelWidth.value ?? compactDefault.value, compactMinimum.value, compactMaximum.value,
))
const leftMaximum = computed(() => Math.min(LEFT_MAX, Math.max(
  LEFT_MIN, effectiveViewportWidth.value - VIEWPORT_MIN - RESIZER_WIDTH * 2 - desktopWidths.value.right,
)))
const rightMaximum = computed(() => Math.min(RIGHT_MAX, Math.max(
  RIGHT_MIN, effectiveViewportWidth.value - VIEWPORT_MIN - RESIZER_WIDTH * 2 - desktopWidths.value.left,
)))
const shellStyle = computed(() => ({
  '--left-panel-width': `${desktopWidths.value.left}px`,
  '--right-panel-width': `${desktopWidths.value.right}px`,
  '--compact-panel-width': `${displayedCompactWidth.value}px`,
  '--panel-resizer-width': `${RESIZER_WIDTH}px`,
  '--viewport-min-width': `${VIEWPORT_MIN}px`,
}))

let activePointerCleanup: (() => void) | undefined

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

function updateWindowWidth(): void {
  activePointerCleanup?.()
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

function panelRange(side: Resizer): { width: number; minimum: number; maximum: number } {
  if (side === 'compact') return {
    width: displayedCompactWidth.value, minimum: compactMinimum.value, maximum: compactMaximum.value,
  }
  return side === 'left'
    ? { width: desktopWidths.value.left, minimum: LEFT_MIN, maximum: leftMaximum.value }
    : { width: desktopWidths.value.right, minimum: RIGHT_MIN, maximum: rightMaximum.value }
}

function setPanelWidth(side: Resizer, width: number): void {
  const { minimum, maximum } = panelRange(side)
  const next = Math.round(clamp(width, minimum, maximum))
  if (side === 'compact') {
    compactPanelWidth.value = next
    return
  }
  emitLayout({
    leftPanelWidth: side === 'left' ? next : desktopWidths.value.left,
    rightPanelWidth: side === 'right' ? next : desktopWidths.value.right,
  })
}

function resizeByKeyboard(side: Resizer, event: KeyboardEvent): void {
  const { width, minimum, maximum } = panelRange(side)
  const step = (event.shiftKey ? 40 : 10) * (side === 'right' ? -1 : 1)
  if (event.key === 'ArrowLeft') setPanelWidth(side, width - step)
  else if (event.key === 'ArrowRight') setPanelWidth(side, width + step)
  else if (event.key === 'Home') setPanelWidth(side, minimum)
  else if (event.key === 'End') setPanelWidth(side, maximum)
  else return
  event.preventDefault()
  event.stopPropagation()
}

function resetPanelWidth(side: Resizer): void {
  setPanelWidth(side, side === 'compact' ? compactDefault.value : side === 'left' ? LEFT_DEFAULT : RIGHT_DEFAULT)
}

function beginPointerResize(
  side: Resizer,
  event: PointerEvent,
): void {
  if (event.button !== 0 || event.isPrimary === false) {
    return
  }

  activePointerCleanup?.()

  const startX = event.clientX
  const startWidth = panelRange(side).width
  const target = event.currentTarget as HTMLElement
  const pointerId = event.pointerId
  resizing.value = side
  target.focus({ preventScroll: true })

  const handleMove = (moveEvent: PointerEvent): void => {
    if (moveEvent.pointerId !== pointerId) return
    const rawDelta = moveEvent.clientX - startX
    setPanelWidth(side, startWidth + rawDelta * (side === 'right' ? -1 : 1))
    moveEvent.preventDefault()
  }

  const finish = (): void => {
    window.removeEventListener('pointermove', handleMove)
    window.removeEventListener('pointerup', finishPointer)
    window.removeEventListener('pointercancel', finishPointer)
    window.removeEventListener('blur', finish)
    target.removeEventListener('lostpointercapture', finishPointer)
    if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId)
    resizing.value = undefined
    activePointerCleanup = undefined
  }
  const finishPointer = (finishEvent: PointerEvent): void => {
    if (finishEvent.pointerId === pointerId) finish()
  }

  target.setPointerCapture?.(pointerId)
  window.addEventListener('pointermove', handleMove, { passive: false })
  window.addEventListener('pointerup', finishPointer)
  window.addEventListener('pointercancel', finishPointer)
  window.addEventListener('blur', finish)
  target.addEventListener('lostpointercapture', finishPointer)
  activePointerCleanup = finish
  event.preventDefault()
  event.stopPropagation()
}

watch([effectiveViewportWidth, activeSidebar], () => activePointerCleanup?.(), { flush: 'sync' })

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
      'editor-shell--resizing': resizing !== undefined,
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
        id="editor-scene-tree-panel"
        class="editor-shell__panel editor-shell__panel--left"
        aria-label="场景树面板"
      >
        <slot name="tree" />
      </aside>

      <div
        v-if="!compact"
        class="editor-shell__resizer"
        :class="{ 'is-resizing': resizing === 'left' }"
        role="separator"
        tabindex="0"
        aria-label="调整场景树宽度"
        aria-controls="editor-scene-tree-panel"
        title="拖动调整宽度，双击恢复默认"
        aria-orientation="vertical"
        :aria-valuemin="LEFT_MIN"
        :aria-valuemax="leftMaximum"
        :aria-valuenow="desktopWidths.left"
        :aria-valuetext="`${desktopWidths.left} 像素`"
        @keydown="resizeByKeyboard('left', $event)"
        @pointerdown="beginPointerResize('left', $event)"
        @dblclick="resetPanelWidth('left')"
      />

      <div
        v-else
        class="editor-shell__resizer editor-shell__resizer--compact"
        :class="{ 'is-resizing': resizing === 'compact' }"
        role="separator"
        tabindex="0"
        :aria-label="activeSidebar === 'tree' ? '调整场景树宽度' : '调整 userData 面板宽度'"
        :aria-controls="activeSidebar === 'tree' ? 'editor-scene-tree-panel' : 'editor-inspector-panel'"
        aria-orientation="vertical"
        title="拖动调整宽度，双击恢复默认"
        :aria-valuemin="compactMinimum"
        :aria-valuemax="compactMaximum"
        :aria-valuenow="displayedCompactWidth"
        :aria-valuetext="`${displayedCompactWidth} 像素`"
        @keydown="resizeByKeyboard('compact', $event)"
        @pointerdown="beginPointerResize('compact', $event)"
        @dblclick="resetPanelWidth('compact')"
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
        :class="{ 'is-resizing': resizing === 'right' }"
        role="separator"
        tabindex="0"
        aria-label="调整 userData 面板宽度"
        aria-controls="editor-inspector-panel"
        title="拖动调整宽度，双击恢复默认"
        aria-orientation="vertical"
        :aria-valuemin="RIGHT_MIN"
        :aria-valuemax="rightMaximum"
        :aria-valuenow="desktopWidths.right"
        :aria-valuetext="`${desktopWidths.right} 像素`"
        @keydown="resizeByKeyboard('right', $event)"
        @pointerdown="beginPointerResize('right', $event)"
        @dblclick="resetPanelWidth('right')"
      />

      <aside
        v-if="!compact || activeSidebar === 'inspector'"
        id="editor-inspector-panel"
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
