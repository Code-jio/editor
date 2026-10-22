<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import EditorIcon from './EditorIcon.vue'

import { IMPORT_PLUGINS, MODEL_FILE_ACCEPT } from '@/services/import/importCapabilities'
import type { OperationAvailability } from '@/stores/editorStore'
import type { TransformMode } from '@/types/editor'

const props = defineProps<{
  availability: OperationAvailability
  modelCount: number
  queueCount: number
  queueTrayOpen: boolean
  transformMode: TransformMode
}>()

const emit = defineEmits<{
  'add-files': [files: File[]]
  'export-all': []
  'export-selected': []
  'remove-selected-model': []
  'clear-workspace': []
  'fit-view': []
  'focus-selection': []
  'transform-mode': [mode: TransformMode]
  'reset-selected-transform': []
  'undo': []
  'redo': []
  'toggle-queue': []
}>()

const fileInput = ref<HTMLInputElement>()
const capabilities = ref<HTMLDetailsElement>()
const capabilitiesSummary = ref<HTMLElement>()
const queueLabel = computed(() => `加载队列，${props.queueCount} 项`)

function dismissCapabilitiesOnPointer(event: PointerEvent): void {
  if (
    capabilities.value?.open
    && !event.composedPath().includes(capabilities.value)
  ) {
    capabilities.value.open = false
  }
}

function dismissCapabilitiesOnEscape(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !capabilities.value?.open) {
    return
  }

  capabilities.value.open = false
  capabilitiesSummary.value?.focus()
  event.preventDefault()
}

onMounted(() => {
  document.addEventListener('pointerdown', dismissCapabilitiesOnPointer)
  document.addEventListener('keydown', dismissCapabilitiesOnEscape)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', dismissCapabilitiesOnPointer)
  document.removeEventListener('keydown', dismissCapabilitiesOnEscape)
})

function openFilePicker(): void {
  if (!props.availability.canAddBatch) {
    return
  }

  fileInput.value?.click()
}

function handleFiles(event: Event): void {
  const input = event.currentTarget as HTMLInputElement
  const files = Array.from(input.files ?? [])

  input.value = ''

  if (files.length > 0 && props.availability.canAddBatch) {
    emit('add-files', files)
  }
}
</script>

<template>
  <header class="editor-toolbar">
    <nav
      class="editor-toolbar__controls"
      aria-label="模型编辑工具栏"
    >
      <div class="editor-toolbar__header">
        <div class="editor-toolbar__brand">
          <span
            class="editor-toolbar__brand-mark"
            aria-hidden="true"
          >
            <EditorIcon name="cube" />
          </span>
          <span>
            <strong>Metadata<span class="editor-toolbar__brand-suffix"> / Studio</span></strong>
            <small>{{ modelCount }} 个模型</small>
          </span>
        </div>

        <div
          class="editor-toolbar__group editor-toolbar__group--files"
          aria-label="文件操作"
        >
          <input
            ref="fileInput"
            class="editor-toolbar__file-input"
            type="file"
            multiple
            :accept="MODEL_FILE_ACCEPT"
            aria-label="选择模型及依赖文件"
            :disabled="!availability.canAddBatch"
            @change="handleFiles"
          >
          <button
            name="add-files"
            type="button"
            class="editor-command editor-command--primary"
            :disabled="!availability.canAddBatch"
            @click="openFilePicker"
          >
            <EditorIcon name="plus" />
            加载模型
          </button>
          <details
            ref="capabilities"
            class="import-capabilities"
          >
            <summary ref="capabilitiesSummary">
              格式支持
              <EditorIcon name="chevron-down" />
            </summary>
            <div
              class="import-capabilities__panel"
              role="region"
              aria-label="模型格式与插件支持"
            >
              <strong>内置导入插件</strong>
              <dl>
                <template
                  v-for="plugin in IMPORT_PLUGINS"
                  :key="plugin.id"
                >
                  <dt>{{ plugin.label }}</dt>
                  <dd>{{ plugin.detail }}</dd>
                </template>
              </dl>
              <p>接入业务属性：将模型与配套 JSON 一起选择，例如 scan.pcd 与 scan.pcd.userdata.json。JSON 对象中的字段会加入模型的 userData，重名字段会提示冲突。</p>
              <p>导出统一为 GLB。压缩几何与纹理解码后导出，文件可能增大。GIS / 3D Tiles 暂未支持。</p>
            </div>
          </details>
          <button
            name="toggle-queue"
            type="button"
            class="editor-command editor-command--queue"
            :class="{ 'editor-command--active': queueTrayOpen }"
            :aria-label="queueLabel"
            :aria-expanded="queueTrayOpen"
            @click="emit('toggle-queue')"
          >
            <EditorIcon name="queue" />
            <span class="editor-command__queue-label">队列</span>
            <span class="editor-command__count">{{ queueCount }}</span>
          </button>
        </div>

        <div
          class="editor-toolbar__group editor-toolbar__group--export"
          aria-label="导出操作"
        >
          <button
            name="export-selected"
            type="button"
            class="editor-command editor-command--export-selected"
            :disabled="!availability.canExportSelected"
            @click="emit('export-selected')"
          >
            导出选中
          </button>
          <button
            name="export-all"
            type="button"
            class="editor-command editor-command--export"
            :disabled="!availability.canExportAll"
            @click="emit('export-all')"
          >
            <EditorIcon name="download" />
            导出全部
          </button>
        </div>
      </div>

      <div class="editor-toolbar__editing">
        <div
          class="editor-toolbar__group editor-toolbar__group--history"
          aria-label="编辑历史"
        >
          <button
            name="undo"
            type="button"
            class="editor-command"
            :disabled="!availability.canUndo"
            title="撤销（Ctrl/Cmd+Z）"
            aria-keyshortcuts="Control+Z Meta+Z"
            @click="emit('undo')"
          >
            <EditorIcon name="undo" />
            撤销
          </button>
          <button
            name="redo"
            type="button"
            class="editor-command"
            :disabled="!availability.canRedo"
            title="重做（Ctrl+Y / Ctrl/Cmd+Shift+Z）"
            aria-keyshortcuts="Control+Y Control+Shift+Z Meta+Shift+Z"
            @click="emit('redo')"
          >
            <EditorIcon name="redo" />
            重做
          </button>
        </div>

        <span
          class="editor-toolbar__divider"
          aria-hidden="true"
        />

        <div
          class="editor-toolbar__group"
          aria-label="零件变换"
        >
          <div class="editor-toolbar__segments">
            <button
              name="transform-translate"
              type="button"
              class="editor-command"
              :class="{ 'editor-command--active': transformMode === 'translate' }"
              :aria-pressed="transformMode === 'translate'"
              :disabled="!availability.canTransformSelection"
              title="平移选中零件"
              @click="emit('transform-mode', 'translate')"
            >
              <EditorIcon name="move" />
              平移
            </button>
            <button
              name="transform-rotate"
              type="button"
              class="editor-command"
              :class="{ 'editor-command--active': transformMode === 'rotate' }"
              :aria-pressed="transformMode === 'rotate'"
              :disabled="!availability.canTransformSelection"
              title="旋转选中零件"
              @click="emit('transform-mode', 'rotate')"
            >
              <EditorIcon name="rotate" />
              旋转
            </button>
            <button
              name="transform-scale"
              type="button"
              class="editor-command"
              :class="{ 'editor-command--active': transformMode === 'scale' }"
              :aria-pressed="transformMode === 'scale'"
              :disabled="!availability.canTransformSelection"
              title="缩放选中零件"
              @click="emit('transform-mode', 'scale')"
            >
              <EditorIcon name="scale" />
              缩放
            </button>
          </div>
          <button
            name="reset-selected-transform"
            type="button"
            class="editor-command"
            :disabled="!availability.canResetSelectedTransform"
            title="恢复选中零件导入时的局部变换"
            @click="emit('reset-selected-transform')"
          >
            <EditorIcon name="reset" />
            重置零件
          </button>
        </div>

        <span
          class="editor-toolbar__divider"
          aria-hidden="true"
        />

        <div
          class="editor-toolbar__group editor-toolbar__group--scene"
          aria-label="场景操作"
        >
          <button
            name="remove-selected-model"
            type="button"
            class="editor-command"
            :disabled="!availability.canRemoveSelectedModel"
            @click="emit('remove-selected-model')"
          >
            <EditorIcon name="trash" />
            移除模型
          </button>
          <button
            name="clear-workspace"
            type="button"
            class="editor-command editor-command--danger"
            :disabled="!availability.canClearWorkspace"
            @click="emit('clear-workspace')"
          >
            <EditorIcon name="clear" />
            清空场景
          </button>
        </div>

        <div
          class="editor-toolbar__group editor-toolbar__group--viewport"
          aria-label="视口操作"
        >
          <button
            name="fit-view"
            type="button"
            class="editor-command"
            :disabled="!availability.canUseViewport"
            @click="emit('fit-view')"
          >
            <EditorIcon name="fit" />
            适配场景
          </button>
          <button
            name="focus-selection"
            type="button"
            class="editor-command"
            :disabled="!availability.canUseViewport || !availability.canSelectLoadedModels"
            @click="emit('focus-selection')"
          >
            <EditorIcon name="focus" />
            聚焦选中
          </button>
        </div>
      </div>
    </nav>
  </header>
</template>

<style scoped>
.editor-toolbar {
  position: relative;
  z-index: 20;
  min-width: 0;
  border-bottom: 1px solid var(--editor-border, #e1dfd7);
  background: var(--editor-panel, #fdfcf9);
}

.editor-toolbar__controls {
  display: flex;
  flex-direction: column;
  height: 92px;
  gap: 0;
  padding: 0;
  overflow: visible;
}

.editor-toolbar__header,
.editor-toolbar__editing {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  min-width: 0;
}

.editor-toolbar__header {
  height: 52px;
  gap: 16px;
  padding: 0 16px;
}

.editor-toolbar__editing {
  height: 40px;
  gap: 10px;
  padding: 0 12px;
  overflow-x: auto;
  border-top: 1px solid var(--editor-border, #e1dfd7);
  background: #f6f5f1;
  scrollbar-width: thin;
  scrollbar-color: #cbc8bd transparent;
}

.editor-toolbar__brand {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  min-width: 180px;
  gap: 8px;
  padding: 0;
  border: 0;
}

.editor-toolbar__brand-mark {
  display: grid;
  width: 28px;
  height: 28px;
  place-items: center;
  border: 1px solid #b94925;
  border-radius: 7px;
  background: #b94925;
  color: #fff9f2;
}

.editor-toolbar__brand-mark :deep(svg) {
  width: 19px;
  height: 19px;
  stroke-width: 1.4;
}

.editor-toolbar__brand strong,
.editor-toolbar__brand small {
  display: block;
  white-space: nowrap;
}

.editor-toolbar__brand strong {
  color: #242824;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.55px;
  line-height: 1.2;
}

.editor-toolbar__brand-suffix {
  color: #70766f;
  font-weight: 400;
}

.editor-toolbar__brand small {
  margin-top: 3px;
  color: #70766f;
  font-size: 10px;
  font-weight: 400;
  line-height: 1;
  letter-spacing: 0;
}

.editor-toolbar__group {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 3px;
}

.editor-toolbar__group--files { gap: 7px; }
.editor-toolbar__group--export { margin-left: auto; gap: 9px; }
.editor-toolbar__group--viewport { margin-left: auto; }

.editor-toolbar__divider {
  flex: 0 0 1px;
  width: 1px;
  height: 20px;
  margin: 0;
  background: var(--editor-border, #e1dfd7);
}

.editor-toolbar__segments {
  display: flex;
  gap: 2px;
  padding: 2px;
  border: 1px solid #e3e0d7;
  border-radius: 7px;
  background: #edece6;
}

.editor-toolbar__file-input {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}

.editor-command {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  gap: 7px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: #61675e;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: color 140ms, background 140ms, border-color 140ms;
}

.editor-command :deep(svg) { width: 16px; height: 16px; }

.editor-command:hover:not(:disabled) {
  border-color: #dfdcd2;
  background: #eeece5;
  color: #242824;
}

.editor-command--active,
.editor-command--active:hover:not(:disabled) {
  border-color: #e8c9b9;
  background: #f7e7de;
  color: #a23e1e;
}

.editor-toolbar__segments .editor-command {
  min-height: 28px;
  padding: 0 9px;
  border-radius: 4px;
}

.editor-toolbar__segments .editor-command--active {
  border-color: #ded6ca;
  background: #fdfcf9;
  color: #a23e1e;
  box-shadow: 0 1px 2px #29271f0a;
}

.editor-toolbar__header .editor-command { min-height: 36px; }

.editor-command--primary {
  padding: 0 13px;
  border-color: #b94925;
  background: #b94925;
  color: #fffaf5;
}

.editor-command--primary:hover:not(:disabled) {
  border-color: #a63e1e;
  background: #a63e1e;
  color: #fffaf5;
}

.editor-command--export {
  padding: 0 13px;
  border-color: #30372f;
  background: #30372f;
  color: #fffdf5;
}

.editor-command--export:hover:not(:disabled) {
  border-color: #20271f;
  background: #20271f;
  color: #fffdf5;
}

.editor-command--danger:hover:not(:disabled) {
  border-color: #e8c9b9;
  background: #f7e7de;
  color: #a23e1e;
}

.editor-command:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.editor-command__count {
  display: inline-grid;
  min-width: 18px;
  height: 18px;
  margin: 0;
  padding: 0 4px;
  place-items: center;
  border-radius: 5px;
  background: #eae8e0;
  color: #62685e;
  font-family: 'IBM Plex Mono', monospace;
  font-size: 10px;
}

.import-capabilities summary {
  display: flex;
  align-items: center;
  min-height: 36px;
  gap: 4px;
  padding: 0 8px;
  border-radius: 6px;
  color: #61675e;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
  list-style: none;
}

.import-capabilities summary::-webkit-details-marker { display: none; }
.import-capabilities summary :deep(svg) { width: 12px; height: 12px; }
.import-capabilities summary:hover,
.import-capabilities[open] summary { background: #f0ede5; color: #a23e1e; }
.import-capabilities summary:focus-visible { outline: 2px solid #b94925; outline-offset: 2px; }

.import-capabilities__panel {
  position: fixed;
  z-index: 40;
  top: 46px;
  left: min(330px, 35vw);
  width: min(440px, 60vw);
  max-height: calc(100dvh - 85px);
  padding: 23px;
  overflow-y: auto;
  border: 1px solid #dfdace;
  border-radius: 12px;
  background: #fdfcf9;
  color: #42483f;
  box-shadow: 0 12px 40px #24251b24;
  font-size: 12px;
  line-height: 1.7;
}

.import-capabilities__panel strong { font-size: 18px; color: #242824; }
.import-capabilities__panel dl { margin: 16px 0; }
.import-capabilities__panel dt { margin-top: 12px; color: #8e4127; font-weight: 600; }
.import-capabilities__panel dd { margin: 3px 0 0; }
.import-capabilities__panel p { margin: 18px 0 0; padding-top: 14px; border-top: 1px solid #e1dfd7; color: #70766f; }

@media (max-width: 1120px) {
  .editor-toolbar__header { gap: 14px; padding: 0 16px; }
  .editor-toolbar__brand { min-width: 175px; gap: 7px; }
  .editor-toolbar__brand strong { font-size: 15px; }
  .editor-toolbar__editing { gap: 8px; padding: 0 12px; }
  .editor-command { gap: 6px; padding: 0 8px; }
}

@media (max-width: 900px) {
  .editor-toolbar__header { gap: 12px; padding: 0 14px; }
  .editor-toolbar__brand { min-width: 160px; }
  .editor-toolbar__brand strong { font-size: 14px; }
  .editor-toolbar__group--files { gap: 3px; }
  .editor-toolbar__group--export { gap: 3px; }
  .editor-command__queue-label { display: none; }
  .editor-command--primary,
  .editor-command--export { padding: 0 10px; }
}

@media (prefers-reduced-motion: reduce) {
  .editor-command { transition: none; }
}
</style>
