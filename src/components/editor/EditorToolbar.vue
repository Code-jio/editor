<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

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
      <div class="editor-toolbar__brand">
        <span
          class="editor-toolbar__brand-mark"
          aria-hidden="true"
        >M</span>
        <span>
          <strong>Metadata Workbench</strong>
          <small>{{ modelCount }} 个模型</small>
        </span>
      </div>

      <div
        class="editor-toolbar__group"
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
          加载模型
        </button>
        <details
          ref="capabilities"
          class="import-capabilities"
        >
          <summary ref="capabilitiesSummary">
            格式支持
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
          class="editor-command"
          :class="{ 'editor-command--active': queueTrayOpen }"
          :aria-label="queueLabel"
          :aria-expanded="queueTrayOpen"
          @click="emit('toggle-queue')"
        >
          队列
          <span class="editor-command__count">{{ queueCount }}</span>
        </button>
      </div>

      <span
        class="editor-toolbar__divider"
        aria-hidden="true"
      />

      <div
        class="editor-toolbar__group"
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
          重做
        </button>
      </div>

      <div
        class="editor-toolbar__group"
        aria-label="零件变换"
      >
        <button
          name="transform-translate"
          type="button"
          class="editor-command"
          :class="{
            'editor-command--active': transformMode === 'translate',
          }"
          :aria-pressed="transformMode === 'translate'"
          :disabled="!availability.canTransformSelection"
          title="平移选中零件"
          @click="emit('transform-mode', 'translate')"
        >
          平移
        </button>
        <button
          name="transform-rotate"
          type="button"
          class="editor-command"
          :class="{
            'editor-command--active': transformMode === 'rotate',
          }"
          :aria-pressed="transformMode === 'rotate'"
          :disabled="!availability.canTransformSelection"
          title="旋转选中零件"
          @click="emit('transform-mode', 'rotate')"
        >
          旋转
        </button>
        <button
          name="transform-scale"
          type="button"
          class="editor-command"
          :class="{
            'editor-command--active': transformMode === 'scale',
          }"
          :aria-pressed="transformMode === 'scale'"
          :disabled="!availability.canTransformSelection"
          title="缩放选中零件"
          @click="emit('transform-mode', 'scale')"
        >
          缩放
        </button>
        <button
          name="reset-selected-transform"
          type="button"
          class="editor-command"
          :disabled="!availability.canResetSelectedTransform"
          title="恢复选中零件导入时的局部变换"
          @click="emit('reset-selected-transform')"
        >
          重置零件
        </button>
      </div>

      <span
        class="editor-toolbar__divider"
        aria-hidden="true"
      />

      <div
        class="editor-toolbar__group"
        aria-label="导出操作"
      >
        <button
          name="export-all"
          type="button"
          class="editor-command"
          :disabled="!availability.canExportAll"
          @click="emit('export-all')"
        >
          导出全部
        </button>
        <button
          name="export-selected"
          type="button"
          class="editor-command"
          :disabled="!availability.canExportSelected"
          @click="emit('export-selected')"
        >
          导出选中
        </button>
      </div>

      <span
        class="editor-toolbar__divider"
        aria-hidden="true"
      />

      <div
        class="editor-toolbar__group"
        aria-label="场景操作"
      >
        <button
          name="remove-selected-model"
          type="button"
          class="editor-command"
          :disabled="!availability.canRemoveSelectedModel"
          @click="emit('remove-selected-model')"
        >
          移除模型
        </button>
        <button
          name="clear-workspace"
          type="button"
          class="editor-command editor-command--danger"
          :disabled="!availability.canClearWorkspace"
          @click="emit('clear-workspace')"
        >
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
          适配场景
        </button>
        <button
          name="focus-selection"
          type="button"
          class="editor-command"
          :disabled="
            !availability.canUseViewport
              || !availability.canSelectLoadedModels
          "
          @click="emit('focus-selection')"
        >
          聚焦选中
        </button>
      </div>
    </nav>
  </header>
</template>

<style scoped>
.import-capabilities { position: relative; }
.import-capabilities summary { padding: 8px; cursor: pointer; }
.import-capabilities__panel { position: absolute; z-index: 40; top: 100%; left: 0; width: min(420px, calc(100vw - 32px)); max-height: 70vh; overflow: auto; padding: 16px; border: 1px solid #365063; background: #0d151b; color: #d9e7ef; }
.import-capabilities__panel dt { margin-top: 12px; font-weight: 600; }
.import-capabilities__panel dd { margin: 4px 0; }
</style>
