<script lang="ts">
export interface ModelViewportPort {
  mountViewport(element: HTMLElement): void
  unmountViewport(): void
  resizeViewport(width: number, height: number): void
  setTransformInteractionEnabled(enabled: boolean): void
  requestViewportSelection(
    clientX: number,
    clientY: number,
  ): Promise<boolean> | boolean | void
  appendFiles(files: readonly File[]): void
}
</script>

<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue'

const props = withDefaults(
  defineProps<{
    port: ModelViewportPort
    hasModels: boolean
    webglError?: string | null
    disabled?: boolean
    dropDisabled?: boolean
    showEmptyState?: boolean
  }>(),
  {
    webglError: null,
    disabled: false,
    dropDisabled: false,
    showEmptyState: true,
  },
)

const emit = defineEmits<{
  'error-change': [error: string | null]
  'selection-error': [error: unknown]
}>()

const canvasHost = ref<HTMLElement>()
const localMountFailed = ref(false)
let resizeObserver: ResizeObserver | undefined
let ownedViewportPort: ModelViewportPort | undefined

const visibleError = computed(() => {
  if (props.webglError !== null && props.webglError.trim().length > 0) {
    return props.webglError
  }

  return localMountFailed.value
    ? '三维视口无法初始化。请检查浏览器图形加速或设备驱动。'
    : null
})

watch(
  visibleError,
  (error) => {
    emit('error-change', error)
  },
  { immediate: true },
)

function hideCanvasFromAssistiveTechnology(container: HTMLElement): void {
  for (const canvas of container.querySelectorAll('canvas')) {
    canvas.setAttribute('aria-hidden', 'true')
    canvas.setAttribute('tabindex', '-1')
  }
}

function handleResize(entries: ResizeObserverEntry[]): void {
  const host = canvasHost.value
  const port = ownedViewportPort

  if (host === undefined || port === undefined) {
    return
  }

  const entry = entries.find((candidate) => candidate.target === host)

  if (
    entry === undefined
    || entry.contentRect.width <= 0
    || entry.contentRect.height <= 0
  ) {
    return
  }

  port.resizeViewport(
    entry.contentRect.width,
    entry.contentRect.height,
  )
}

function reportInteractionError(error: unknown): void {
  try {
    emit('selection-error', error)
  } catch {
    // A consumer error must not interrupt ownership cleanup.
  }
}

function syncTransformInteraction(): void {
  const port = ownedViewportPort
  if (port === undefined) {
    return
  }
  try {
    port.setTransformInteractionEnabled(
      !props.disabled && visibleError.value === null,
    )
  } catch (error: unknown) {
    reportInteractionError(error)
  }
}

watch(
  [() => props.disabled, visibleError],
  syncTransformInteraction,
)

function releaseViewportOwnership(): void {
  const observer = resizeObserver
  const port = ownedViewportPort

  resizeObserver = undefined
  ownedViewportPort = undefined

  if (port === undefined) {
    return
  }

  try {
    observer?.disconnect()
  } catch (error: unknown) {
    reportInteractionError(error)
  }

  try {
    port.setTransformInteractionEnabled(false)
  } catch (error: unknown) {
    reportInteractionError(error)
  }

  try {
    port.unmountViewport()
  } catch (error: unknown) {
    reportInteractionError(error)
  }
}

function handlePointerSelection(event: MouseEvent): void {
  if (props.disabled || visibleError.value !== null) {
    return
  }

  try {
    void Promise.resolve(
      props.port.requestViewportSelection(event.clientX, event.clientY),
    ).catch((error: unknown) => {
      emit('selection-error', error)
    })
  } catch (error: unknown) {
    emit('selection-error', error)
  }
}

function handleDragOver(event: DragEvent): void {
  event.preventDefault()

  if (event.dataTransfer !== null) {
    event.dataTransfer.dropEffect =
      props.disabled || props.dropDisabled ? 'none' : 'copy'
  }
}

function handleDrop(event: DragEvent): void {
  event.preventDefault()

  if (props.disabled || props.dropDisabled) {
    return
  }

  const files = Array.from(event.dataTransfer?.files ?? [])

  if (files.length > 0) {
    props.port.appendFiles(files)
  }
}

onMounted(() => {
  const host = canvasHost.value

  if (host === undefined) {
    return
  }

  const port = props.port
  ownedViewportPort = port

  try {
    port.mountViewport(host)
    hideCanvasFromAssistiveTechnology(host)
    syncTransformInteraction()

    const observer = new ResizeObserver(handleResize)
    resizeObserver = observer
    observer.observe(host)
  } catch {
    localMountFailed.value = true
    releaseViewportOwnership()
    return
  }
})

onBeforeUnmount(() => {
  releaseViewportOwnership()
})
</script>

<template>
  <section
    class="model-viewport"
    :class="{
      'model-viewport--empty': !hasModels,
      'model-viewport--disabled': disabled,
      'model-viewport--error': visibleError !== null,
    }"
    role="region"
    aria-label="三维模型视口"
    @dragover="handleDragOver"
    @drop="handleDrop"
  >
    <div
      ref="canvasHost"
      class="model-viewport__canvas"
      data-testid="model-viewport-canvas"
      @click="handlePointerSelection"
    />

    <div
      v-if="visibleError !== null"
      class="model-viewport__message model-viewport__message--error"
      role="alert"
    >
      <span
        class="model-viewport__signal"
        aria-hidden="true"
      >!</span>
      <div>
        <p class="model-viewport__message-label">
          WEBGL BLOCKED
        </p>
        <strong>{{ visibleError }}</strong>
      </div>
    </div>

    <div
      v-else-if="!hasModels && showEmptyState"
      class="model-viewport__message model-viewport__message--empty"
      data-testid="viewport-empty-state"
      aria-live="polite"
    >
      <span
        class="model-viewport__reticle"
        aria-hidden="true"
      />
      <div>
        <p class="model-viewport__message-label">
          LOCAL MODEL INTAKE
        </p>
        <strong>拖入模型与依赖文件</strong>
        <span>GLB · glTF · FBX · OBJ</span>
      </div>
    </div>

    <div class="model-viewport__corner model-viewport__corner--top" />
    <div class="model-viewport__corner model-viewport__corner--bottom" />

    <slot />
  </section>
</template>

<style scoped>
.model-viewport {
  --viewport-bg: var(--editor-viewport, #090d11);
  --viewport-grid: color-mix(
    in srgb,
    var(--editor-border, #263540) 36%,
    transparent
  );
  --viewport-text: var(--editor-text, #d8e2ea);
  --viewport-muted: var(--editor-text-muted, #718390);
  --viewport-accent: var(--editor-selection, #35c6d0);
  --viewport-danger: var(--editor-danger, #e05b5b);
  position: relative;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  color: var(--viewport-text);
  background:
    linear-gradient(var(--viewport-grid) 1px, transparent 1px),
    linear-gradient(90deg, var(--viewport-grid) 1px, transparent 1px),
    var(--viewport-bg);
  background-position: center;
  background-size: 48px 48px;
  outline: none;
}

.model-viewport__canvas {
  position: absolute;
  inset: 0;
  overflow: hidden;
}

.model-viewport__canvas :deep(canvas) {
  display: block;
  width: 100%;
  height: 100%;
}

.model-viewport__message {
  position: absolute;
  top: 50%;
  left: 50%;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 16px;
  min-width: min(380px, calc(100% - 48px));
  padding: 17px 19px;
  background: rgb(10 15 20 / 88%);
  border: 1px solid var(--editor-border, #263540);
  box-shadow: 0 12px 32px rgb(0 0 0 / 38%);
  transform: translate(-50%, -50%);
  pointer-events: none;
}

.model-viewport__message strong,
.model-viewport__message span {
  display: block;
}

.model-viewport__message strong {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.025em;
}

.model-viewport__message div > span {
  margin-top: 5px;
  color: var(--viewport-muted);
  font-family: "IBM Plex Mono", monospace;
  font-size: 10px;
  letter-spacing: 0.08em;
}

.model-viewport__message-label {
  margin: 0 0 4px;
  color: var(--viewport-accent);
  font-family: "IBM Plex Mono", monospace;
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.18em;
}

.model-viewport__message--error {
  border-color: color-mix(in srgb, var(--viewport-danger) 65%, transparent);
}

.model-viewport__message--error .model-viewport__message-label {
  color: var(--viewport-danger);
}

.model-viewport__signal {
  display: grid;
  flex: none;
  width: 34px;
  height: 34px;
  place-items: center;
  color: var(--viewport-danger);
  font-family: "IBM Plex Mono", monospace;
  font-size: 18px;
  border: 1px solid currentcolor;
}

.model-viewport__reticle {
  position: relative;
  display: block;
  flex: none;
  width: 36px;
  height: 36px;
  border: 1px solid var(--viewport-accent);
  border-radius: 50%;
}

.model-viewport__reticle::before,
.model-viewport__reticle::after {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 50px;
  height: 1px;
  content: "";
  background: var(--viewport-accent);
  transform: translate(-50%, -50%);
}

.model-viewport__reticle::after {
  transform: translate(-50%, -50%) rotate(90deg);
}

.model-viewport__corner {
  position: absolute;
  z-index: 1;
  width: 22px;
  height: 22px;
  pointer-events: none;
}

.model-viewport__corner--top {
  top: 14px;
  right: 14px;
  border-top: 1px solid var(--viewport-muted);
  border-right: 1px solid var(--viewport-muted);
}

.model-viewport__corner--bottom {
  bottom: 14px;
  left: 14px;
  border-bottom: 1px solid var(--viewport-muted);
  border-left: 1px solid var(--viewport-muted);
}

.model-viewport--disabled {
  cursor: not-allowed;
}

@media (forced-colors: active) {
  .model-viewport,
  .model-viewport__message {
    border: 1px solid CanvasText;
  }
}

@media (prefers-reduced-motion: reduce) {
  .model-viewport * {
    scroll-behavior: auto !important;
  }
}
</style>
