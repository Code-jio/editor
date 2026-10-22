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
let resolutionQuery: MediaQueryList | undefined
let windowResizeListening = false
let observedPixelRatio = 1
let lastContentSize: { width: number; height: number } | undefined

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

  if (entry !== undefined) {
    lastContentSize = entry.contentRect.width > 0 && entry.contentRect.height > 0
      ? { width: entry.contentRect.width, height: entry.contentRect.height }
      : undefined
  }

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

function readPixelRatio(): number {
  const ratio = window.devicePixelRatio
  return Number.isFinite(ratio) && ratio > 0 ? ratio : 1
}

function closeNavigationHelp(event: KeyboardEvent): void {
  const details = event.currentTarget as HTMLDetailsElement
  details.open = false
  details.querySelector('summary')?.focus()
}

function releaseResolutionQuery(): void {
  const query = resolutionQuery
  resolutionQuery = undefined
  query?.removeEventListener('change', handlePixelRatioChange)
}

function watchPixelRatio(): void {
  releaseResolutionQuery()
  if (typeof window.matchMedia !== 'function') {
    return
  }
  // A resolution query changes when leaving its current DPR. Recreate it for
  // the new screen/zoom level so subsequent changes are observed as well.
  resolutionQuery = window.matchMedia(`(resolution: ${observedPixelRatio}dppx)`)
  resolutionQuery.addEventListener('change', handlePixelRatioChange)
}

function handlePixelRatioChange(): void {
  const host = canvasHost.value
  const port = ownedViewportPort
  if (host === undefined || port === undefined) {
    return
  }
  const ratio = readPixelRatio()
  if (ratio === observedPixelRatio) {
    return
  }
  observedPixelRatio = ratio
  try {
    watchPixelRatio()
  } catch (error: unknown) {
    reportInteractionError(error)
  }
  try {
    const bounds = host.getBoundingClientRect()
    const size = bounds.width > 0 && bounds.height > 0 ? bounds : lastContentSize
    if (size !== undefined) {
      port.resizeViewport(size.width, size.height)
    }
  } catch (error: unknown) {
    reportInteractionError(error)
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
  lastContentSize = undefined

  if (windowResizeListening) {
    windowResizeListening = false
    try {
      window.removeEventListener('resize', handlePixelRatioChange)
    } catch (error: unknown) {
      reportInteractionError(error)
    }
  }
  try {
    releaseResolutionQuery()
  } catch (error: unknown) {
    reportInteractionError(error)
  }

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
    observedPixelRatio = readPixelRatio()
    windowResizeListening = true
    window.addEventListener('resize', handlePixelRatioChange)
    watchPixelRatio()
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
          无法显示模型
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
        <strong>拖入模型与依赖文件</strong>
        <span>模型、纹理和配套 JSON 可一起拖入</span>
      </div>
    </div>

    <details
      v-if="hasModels && visibleError === null"
      class="model-viewport__help"
      @keydown.esc.stop.prevent="closeNavigationHelp"
    >
      <summary
        aria-label="视图操作帮助"
        title="视图操作帮助"
      >
        ?
      </summary>
      <div class="model-viewport__help-content">
        <span>拖动旋转</span>
        <span>右键平移</span>
        <span>滚轮缩放</span>
      </div>
    </details>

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
  --viewport-text: var(--editor-viewport-text, #edf0e9);
  --viewport-muted: var(--editor-viewport-muted, #a8b2aa);
  --viewport-accent: #df946f;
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
  box-sizing: border-box;
  width: min(420px, calc(100% - 40px));
  padding: 20px 22px;
  background: #242927f5;
  border: 1px solid #a8b2aa40;
  border-radius: 8px;
  box-shadow: 0 12px 32px rgb(0 0 0 / 24%);
  transform: translate(-50%, -50%);
  pointer-events: none;
}

.model-viewport__message strong,
.model-viewport__message span {
  display: block;
}

.model-viewport__message strong {
  font-size: 15px;
  font-weight: 600;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.model-viewport__message div > span {
  margin-top: 7px;
  color: var(--viewport-muted);
  font-family: "IBM Plex Mono", monospace;
  font-size: 11px;
  line-height: 1.8;
  letter-spacing: 0.025em;
}

.model-viewport__message-label {
  margin: 0 0 6px;
  color: var(--viewport-accent);
  font-family: "IBM Plex Mono", monospace;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.12em;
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

.model-viewport__help {
  position: absolute;
  z-index: 1;
  right: 12px;
  bottom: 12px;
  color: var(--viewport-text);
  font-size: 12px;
}

.model-viewport__help summary {
  display: grid;
  width: 30px;
  height: 30px;
  place-items: center;
  border: 1px solid #a8b2aa40;
  border-radius: 50%;
  background: #242927e6;
  list-style: none;
  cursor: pointer;
}

.model-viewport__help summary::-webkit-details-marker {
  display: none;
}

.model-viewport__help summary:focus-visible {
  outline: 2px solid var(--viewport-accent);
  outline-offset: 3px;
}

.model-viewport__help-content {
  position: absolute;
  right: 0;
  bottom: 38px;
  display: grid;
  gap: 8px;
  width: max-content;
  padding: 12px 16px;
  border: 1px solid #a8b2aa38;
  border-radius: 6px;
  background: #242927;
  white-space: nowrap;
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
