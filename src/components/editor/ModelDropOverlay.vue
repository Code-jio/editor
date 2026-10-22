<script setup lang="ts">
import { MODEL_FILE_ACCEPT } from '@/services/import/importCapabilities'

const props = withDefaults(
  defineProps<{
    active: boolean
    disabled?: boolean
    hasModels?: boolean
  }>(),
  {
    disabled: false,
    hasModels: false,
  },
)

const emit = defineEmits<{
  'add-files': [files: File[]]
}>()

function handleFiles(event: Event): void {
  const input = event.currentTarget as HTMLInputElement
  const files = Array.from(input.files ?? [])

  input.value = ''

  if (files.length > 0 && !props.disabled) {
    emit('add-files', files)
  }
}
</script>

<template>
  <div
    class="model-drop-overlay"
    :class="{
      'model-drop-overlay--active': active,
      'model-drop-overlay--empty': !hasModels,
      'model-drop-overlay--disabled': disabled,
    }"
    data-testid="drop-overlay"
    :aria-hidden="active || !hasModels ? undefined : 'true'"
  >
    <div class="model-drop-overlay__target">
      <svg
        class="model-drop-overlay__illustration"
        viewBox="0 0 128 128"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M64 9 111 36v55L64 119 17 91V36Z"
          stroke="currentColor"
          stroke-opacity=".25"
          stroke-dasharray="3 5"
        />
        <path
          d="m64 26 32 18v39L64 102 32 83V44Z"
          fill="#303832"
          stroke="currentColor"
          stroke-width="1.5"
        />
        <path
          d="m32 44 32 19 32-19M64 63v39"
          stroke="currentColor"
          stroke-width="1.5"
        />
        <path
          d="m64 26 32 18-32 19-32-19Z"
          fill="currentColor"
          fill-opacity=".12"
        />
        <path
          d="M10 64H0m128 0h-10M64 0v9m0 110v9"
          stroke="#a8b2aa"
          stroke-opacity=".45"
        />
        <circle
          cx="64"
          cy="63"
          r="3"
          fill="currentColor"
        />
      </svg>
      <strong>
        {{ active ? '松开以加载文件' : '拖入模型' }}
      </strong>
      <span>模型、纹理和配套 JSON 可一起选择</span>
      <label
        v-if="!active && !hasModels"
        class="model-drop-overlay__picker"
        :class="{ 'is-disabled': disabled }"
      >
        <span aria-hidden="true">＋</span> 选择文件
        <input
          type="file"
          multiple
          :accept="MODEL_FILE_ACCEPT"
          :disabled="disabled"
          aria-label="选择文件"
          @change="handleFiles"
        >
      </label>
    </div>
  </div>
</template>
