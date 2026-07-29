<script setup lang="ts">
import { computed } from 'vue'

import type {
  LoadPhase,
  LoadQueueItemDto,
  QueueItemId,
  QueueItemStatus,
} from '@/types/editor'

const props = withDefaults(
  defineProps<{
    items: readonly LoadQueueItemDto[]
    open: boolean
    actionsDisabled?: boolean
  }>(),
  {
    actionsDisabled: false,
  },
)

const emit = defineEmits<{
  retry: [queueItemId: QueueItemId]
  remove: [queueItemId: QueueItemId]
  toggle: []
}>()

const orderedItems = computed(() =>
  [...props.items].sort(
    (left, right) =>
      left.stableOrder - right.stableOrder
      || left.attempt - right.attempt,
  ),
)

const runningCount = computed(() =>
  props.items.filter(
    (item) => item.status === 'queued' || item.status === 'loading',
  ).length,
)

const failedCount = computed(() =>
  props.items.filter((item) => item.status === 'failed').length,
)

const statusLabels: Record<QueueItemStatus, string> = {
  queued: '等待中',
  loading: '加载中',
  succeeded: '已加载',
  failed: '失败',
  cancelled: '已取消',
}

const phaseLabels: Record<LoadPhase, string> = {
  waiting: '等待',
  reading: '读取文件',
  'resolving-dependencies': '解析依赖',
  parsing: '解析模型',
  committing: '提交场景',
  finished: '完成',
}

function canRetry(item: LoadQueueItemDto): boolean {
  return item.status === 'failed'
}

function canRemove(item: LoadQueueItemDto): boolean {
  return (
    item.status === 'queued'
    || item.status === 'failed'
    || item.status === 'cancelled'
  )
}

function errorResourcePath(item: LoadQueueItemDto): string | undefined {
  return item.error?.resourcePath
}

function progressPercent(item: LoadQueueItemDto): number | null {
  if (item.progress === null) {
    return null
  }

  return Math.round(Math.max(0, Math.min(1, item.progress)) * 100)
}
</script>

<template>
  <section
    class="model-load-queue"
    aria-labelledby="load-queue-title"
  >
    <button
      name="toggle-queue"
      class="model-load-queue__summary"
      type="button"
      :aria-expanded="open"
      aria-controls="load-queue-content"
      @click="emit('toggle')"
    >
      <span>
        <strong id="load-queue-title">加载队列</strong>
        <small>{{ items.length }} 项</small>
      </span>
      <span
        class="model-load-queue__metrics"
        aria-live="polite"
      >
        <span v-if="runningCount > 0">{{ runningCount }} 项处理中</span>
        <span
          v-if="failedCount > 0"
          class="is-error"
        >
          {{ failedCount }} 项失败
        </span>
        <span aria-hidden="true">{{ open ? '⌄' : '⌃' }}</span>
      </span>
    </button>

    <div
      v-if="open"
      id="load-queue-content"
      class="model-load-queue__content"
    >
      <p
        v-if="orderedItems.length === 0"
        class="model-load-queue__empty"
      >
        队列为空。拖入模型文件后，主模型会按稳定顺序逐项加载。
      </p>

      <ol
        v-else
        class="model-load-queue__list"
      >
        <li
          v-for="item in orderedItems"
          :key="`${item.queueItemId}:${item.attempt}`"
          class="model-load-queue__item"
          :class="`is-${item.status}`"
          :data-queue-item="item.queueItemId"
        >
          <span class="model-load-queue__order">
            {{ item.stableOrder + 1 }}
          </span>

          <div class="model-load-queue__identity">
            <strong :title="item.mainFileName">{{ item.mainFileName }}</strong>
            <small>
              {{ item.format.toUpperCase() }}
              · 第 {{ item.attempt }} 次
              · {{ phaseLabels[item.phase] }}
            </small>
          </div>

          <div class="model-load-queue__progress">
            <div
              v-if="item.status === 'loading'"
              class="model-load-queue__progress-track"
              role="progressbar"
              :aria-label="`${item.mainFileName} 加载进度`"
              :aria-valuemin="0"
              :aria-valuemax="100"
              :aria-valuenow="progressPercent(item) ?? undefined"
            >
              <span
                :class="{ 'is-indeterminate': item.progress === null }"
                :style="{
                  width:
                    item.progress === null
                      ? undefined
                      : `${progressPercent(item)}%`,
                }"
              />
            </div>
            <span class="model-load-queue__status">
              {{ statusLabels[item.status] }}
            </span>
          </div>

          <div class="model-load-queue__actions">
            <button
              v-if="canRetry(item)"
              name="retry"
              type="button"
              :disabled="actionsDisabled"
              @click="emit('retry', item.queueItemId)"
            >
              重试
            </button>
            <button
              v-if="canRemove(item)"
              name="remove"
              type="button"
              :disabled="actionsDisabled"
              @click="emit('remove', item.queueItemId)"
            >
              移除
            </button>
          </div>

          <details
            v-if="item.error !== null || item.warnings.length > 0"
            class="model-load-queue__details"
          >
            <summary>
              {{ item.error !== null ? '查看错误' : '查看警告' }}
            </summary>
            <p v-if="item.error !== null">
              <strong>{{ item.error.userMessage }}</strong>
              <span v-if="errorResourcePath(item)">
                资源：{{ errorResourcePath(item) }}
              </span>
            </p>
            <ul v-if="item.warnings.length > 0">
              <li
                v-for="(warning, index) in item.warnings"
                :key="`${warning.code}:${index}`"
              >
                {{ warning.message }}
              </li>
            </ul>
          </details>
        </li>
      </ol>
    </div>
  </section>
</template>
