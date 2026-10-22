<script setup lang="ts">
import { computed } from 'vue'

import type {
  LoadQueueItemDto,
  ModelStatistics,
} from '@/types/editor'
import type {
  QueuePhase,
  WorkspacePhase,
} from '@/stores/editorStore'

const props = defineProps<{
  modelCount: number
  totalBytes: number
  statistics: ModelStatistics
  queueItems: readonly LoadQueueItemDto[]
  queuePhase: QueuePhase
  workspacePhase: WorkspacePhase
}>()

const numberFormatter = new Intl.NumberFormat('zh-CN')
const activeQueueCount = computed(() =>
  props.queueItems.filter(
    (item) => item.status === 'queued' || item.status === 'loading',
  ).length,
)
const failedQueueCount = computed(() =>
  props.queueItems.filter((item) => item.status === 'failed').length,
)
const workspaceLabel = computed(() => {
  if (props.workspacePhase === 'exporting') {
    return '正在生成 GLB'
  }

  if (props.queuePhase === 'running') {
    return `队列处理中 · ${activeQueueCount.value} 项待完成`
  }

  if (failedQueueCount.value > 0) {
    return `队列空闲 · ${failedQueueCount.value} 项失败`
  }

  return props.modelCount > 0 ? '工作区就绪' : '等待加载模型'
})

function formatNumber(value: number): string {
  return numberFormatter.format(value)
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }

  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unitIndex = 0

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }

  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unitIndex]}`
}
</script>

<template>
  <footer
    class="model-status-bar"
    aria-label="模型工作区状态"
  >
    <span
      class="model-status-bar__state"
      aria-live="polite"
    >
      <i
        :class="{
          'is-busy':
            queuePhase === 'running' || workspacePhase === 'exporting',
          'is-error': failedQueueCount > 0,
        }"
        aria-hidden="true"
      />
      {{ workspaceLabel }}
    </span>
    <dl>
      <div>
        <dt>模型</dt>
        <dd>{{ formatNumber(modelCount) }}</dd>
      </div>
      <div>
        <dt>文件</dt>
        <dd>{{ formatBytes(totalBytes) }}</dd>
      </div>
      <div>
        <dt>节点</dt>
        <dd>{{ formatNumber(statistics.nodeCount) }}</dd>
      </div>
      <div>
        <dt>三角面</dt>
        <dd>{{ formatNumber(statistics.triangleCount) }}</dd>
      </div>
      <div>
        <dt>点</dt>
        <dd>{{ formatNumber(statistics.pointCount) }}</dd>
      </div>
      <div>
        <dt>材质</dt>
        <dd>{{ formatNumber(statistics.materialCount) }}</dd>
      </div>
      <div>
        <dt>纹理</dt>
        <dd>{{ formatNumber(statistics.textureCount) }}</dd>
      </div>
    </dl>
    <span class="model-status-bar__privacy">
      本地处理 · 不上传
    </span>
  </footer>
</template>
