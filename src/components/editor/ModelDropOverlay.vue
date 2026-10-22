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
      <span
        class="model-drop-overlay__glyph"
        aria-hidden="true"
      >＋</span>
      <strong>
        {{ active ? '释放文件以追加到加载队列' : '拖入模型与依赖文件' }}
      </strong>
      <span>支持 GLB、glTF、FBX、OBJ、STL、PLY、STEP、IGES、IFC；同批次文件共同解析依赖</span>
      <label
        v-if="!active && !hasModels"
        class="model-drop-overlay__picker"
        :class="{ 'is-disabled': disabled }"
      >
        选择多个文件
        <input
          type="file"
          multiple
          :accept="MODEL_FILE_ACCEPT"
          :disabled="disabled"
          @change="handleFiles"
        >
      </label>
    </div>
  </div>
</template>
