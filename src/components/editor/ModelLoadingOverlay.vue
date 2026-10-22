<script setup lang="ts">
import { computed } from 'vue'

import type { ModelLoadingProgress } from '@/editor/modelLoadingProgress'

const props = defineProps<{ progress: ModelLoadingProgress }>()

// Decoders report parsing progress, not completion of the entire import.
const percentage = computed(() => {
  const value = props.progress.phaseProgress
  return props.progress.phase === 'parsing' && value !== null
    && Number.isFinite(value) && value >= 0 && value < 1
    ? Math.min(99, Math.round(value * 100))
    : null
})
const phaseLabel = computed(() => {
  switch (props.progress.phase) {
    case 'waiting': return '等待加载'
    case 'reading': return '读取文件'
    case 'resolving-dependencies': return '读取关联资源'
    case 'parsing': return props.progress.phaseProgress === 1 ? '整理模型' : '解析模型'
    case 'committing': return '加入场景'
    case 'finished': return '完成加载'
    default: return '加载模型'
  }
})
const progressDescription = computed(() => percentage.value === null
  ? phaseLabel.value
  : `解析进度约 ${percentage.value}%`,
)
</script>

<template>
  <div class="model-loading-overlay">
    <div class="model-loading-overlay__card">
      <div class="model-loading-overlay__heading">
        <strong>正在加载模型</strong>
        <span
          v-if="progress.total > 1"
          class="model-loading-overlay__count"
        >已处理 {{ progress.settled }} / {{ progress.total }}</span>
      </div>
      <p
        class="model-loading-overlay__file"
        :title="progress.fileName"
      >
        {{ progress.fileName }}
      </p>
      <div
        class="model-loading-overlay__track"
        :class="{ 'is-indeterminate': percentage === null }"
        role="progressbar"
        aria-label="模型加载进度"
        :aria-valuemin="0"
        :aria-valuemax="100"
        :aria-valuenow="percentage ?? undefined"
        :aria-valuetext="progressDescription"
      >
        <span :style="percentage === null ? undefined : { width: `${percentage}%` }" />
      </div>
      <div class="model-loading-overlay__detail">
        <span role="status">{{ phaseLabel }}</span>
        <span v-if="percentage !== null">约 {{ percentage }}%</span>
        <span v-else-if="progress.failed > 0">{{ progress.failed }} 个失败</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.model-loading-overlay {
  position: absolute;
  z-index: 3;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgb(20 25 22 / 48%);
  cursor: progress;
}

.model-loading-overlay__card {
  width: min(100%, 340px);
  min-width: 0;
  padding: 22px 24px 18px;
  border: 1px solid rgb(213 224 214 / 18%);
  border-radius: 10px;
  background: rgb(39 46 41 / 94%);
  box-shadow: 0 12px 36px rgb(0 0 0 / 20%);
  color: #edf0e9;
}

.model-loading-overlay__heading,
.model-loading-overlay__detail {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.model-loading-overlay__heading strong {
  font-size: 14px;
  font-weight: 600;
}

.model-loading-overlay__count,
.model-loading-overlay__detail {
  color: #bac4bc;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.model-loading-overlay__count {
  white-space: nowrap;
}

.model-loading-overlay__file {
  overflow: hidden;
  margin: 14px 0 18px;
  color: #dce2da;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-loading-overlay__track {
  height: 4px;
  overflow: hidden;
  border-radius: 2px;
  background: rgb(224 235 226 / 14%);
}

.model-loading-overlay__track span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: #c9d7a7;
  transition: width 160ms ease-out;
}

.model-loading-overlay__track.is-indeterminate span {
  width: 38%;
  animation: loading-sweep 1.2s ease-in-out infinite alternate;
}

.model-loading-overlay__detail {
  margin-top: 10px;
  min-height: 18px;
}

@keyframes loading-sweep {
  from { transform: translateX(0); }
  to { transform: translateX(163%); }
}

@media (prefers-reduced-motion: reduce) {
  .model-loading-overlay__track span {
    transition: none;
  }

  .model-loading-overlay__track.is-indeterminate span {
    opacity: 0.55;
    animation: none;
    transform: translateX(80%);
  }
}

@media (forced-colors: active) {
  .model-loading-overlay__card {
    border-color: CanvasText;
    background: Canvas;
    color: CanvasText;
  }

  .model-loading-overlay__track {
    border: 1px solid CanvasText;
  }

  .model-loading-overlay__track span {
    background: Highlight;
    forced-color-adjust: none;
  }
}
</style>
