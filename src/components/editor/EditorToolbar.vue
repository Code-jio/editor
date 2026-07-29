<script setup lang="ts">
import { computed, ref } from 'vue'

import type { OperationAvailability } from '@/stores/editorStore'

const props = defineProps<{
  availability: OperationAvailability
  modelCount: number
  queueCount: number
  queueTrayOpen: boolean
}>()

const emit = defineEmits<{
  'add-files': [files: File[]]
  'export-all': []
  'export-selected': []
  'remove-selected-model': []
  'clear-workspace': []
  'fit-view': []
  'focus-selection': []
  'toggle-queue': []
}>()

const fileInput = ref<HTMLInputElement>()
const queueLabel = computed(() => `加载队列，${props.queueCount} 项`)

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
          accept=".glb,.gltf,.fbx,.obj,.bin,.mtl,.png,.jpg,.jpeg,.webp,.ktx2"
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
