<script setup lang="ts">
import { computed, ref } from 'vue'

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
const statisticsDetails = ref<HTMLDetailsElement>()
const statisticsSummary = ref<HTMLElement>()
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
    return `处理中 · ${activeQueueCount.value} 项`
  }

  if (failedQueueCount.value > 0) {
    return `${failedQueueCount.value} 项加载失败`
  }

  return props.modelCount > 0 ? '' : '等待加载模型'
})

function dismissStatistics(event: KeyboardEvent): void {
  if (!statisticsDetails.value?.open) {
    return
  }

  statisticsDetails.value.open = false
  statisticsSummary.value?.focus()
  event.preventDefault()
}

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
      v-show="workspaceLabel"
      class="model-status-bar__state"
      aria-live="polite"
    >
      <i
        v-if="workspaceLabel"
        :class="{
          'is-busy':
            queuePhase === 'running' || workspacePhase === 'exporting',
          'is-error': failedQueueCount > 0,
        }"
        aria-hidden="true"
      />
      {{ workspaceLabel }}
    </span>
    <dl class="model-status-bar__primary-metrics">
      <div v-if="statistics.triangleCount > 0">
        <dt>三角面</dt>
        <dd>{{ formatNumber(statistics.triangleCount) }}</dd>
      </div>
      <div v-if="statistics.pointCount > 0">
        <dt>点</dt>
        <dd>{{ formatNumber(statistics.pointCount) }}</dd>
      </div>
    </dl>
    <details
      ref="statisticsDetails"
      class="model-status-bar__statistics"
      @keydown.esc="dismissStatistics"
    >
      <summary ref="statisticsSummary">
        统计
      </summary>
      <div
        class="model-status-bar__statistics-panel"
        role="region"
        aria-label="场景统计"
      >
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
            <dt>网格</dt>
            <dd>{{ formatNumber(statistics.meshCount) }}</dd>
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
          <div>
            <dt>动画</dt>
            <dd>{{ formatNumber(statistics.animationCount) }}</dd>
          </div>
        </dl>
      </div>
    </details>
  </footer>
</template>

<style scoped>
.model-status-bar {
  position: relative;
  overflow: visible;
  font-size: 11px;
}

.model-status-bar__state {
  min-width: 0;
}

.model-status-bar__state:empty,
.model-status-bar__primary-metrics:empty {
  display: none;
}

.model-status-bar__statistics {
  flex: 0 0 auto;
  margin-left: auto;
}

.model-status-bar__statistics summary {
  display: flex;
  min-height: 26px;
  align-items: center;
  padding: 0 8px;
  border-radius: 4px;
  color: var(--editor-text-muted);
  cursor: pointer;
  list-style: none;
}

.model-status-bar__statistics summary::-webkit-details-marker {
  display: none;
}

.model-status-bar__statistics summary:hover,
.model-status-bar__statistics[open] summary {
  background: var(--editor-panel-raised);
  color: var(--editor-text);
}

.model-status-bar__statistics summary:focus-visible {
  outline: 2px solid var(--editor-accent);
  outline-offset: -2px;
}

.model-status-bar__statistics-panel {
  position: absolute;
  right: 8px;
  bottom: calc(100% + 6px);
  width: min(240px, calc(100vw - 24px));
  max-height: calc(100dvh - 80px);
  padding: 14px;
  overflow-y: auto;
  border: 1px solid var(--editor-border);
  border-radius: 8px;
  background: var(--editor-panel);
  box-shadow: 0 5px 24px #2428241a;
}

.model-status-bar__statistics-panel dl {
  display: grid;
  gap: 9px;
  overflow: visible;
}

.model-status-bar__statistics-panel dl > div {
  justify-content: space-between;
  gap: 16px;
}
</style>
