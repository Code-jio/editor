<script setup lang="ts">
import { computed, ref } from 'vue'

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
  retry: [queueItemId: QueueItemId, dependencies?: File[]]
  remove: [queueItemId: QueueItemId]
  toggle: []
}>()

const dependencyInput = ref<HTMLInputElement>()
let pendingSupplement: { queueItemId: QueueItemId, attempt: number } | null = null

function canSupplement(item: LoadQueueItemDto): boolean {
  return item.status === 'failed' && item.error?.code === 'MISSING_DEPENDENCY'
}

function chooseDependencies(item: LoadQueueItemDto): void {
  if (props.actionsDisabled || !canSupplement(item)) {
    return
  }
  pendingSupplement = { queueItemId: item.queueItemId, attempt: item.attempt }
  if (dependencyInput.value !== undefined) {
    dependencyInput.value.value = ''
    dependencyInput.value.click()
  }
}

function handleDependencies(event: Event): void {
  const input = event.currentTarget as HTMLInputElement
  const files = Array.from(input.files ?? [])
  const target = pendingSupplement
  pendingSupplement = null
  input.value = ''
  const current = props.items.find((item) => item.queueItemId === target?.queueItemId)
  if (
    props.actionsDisabled || files.length === 0 || current === undefined
    || current.attempt !== target?.attempt || !canSupplement(current)
  ) {
    return
  }
  emit('retry', current.queueItemId, files)
}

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

const warningCount = computed(() =>
  props.items.filter((item) => item.warnings.length > 0).length,
)

const visible = computed(() =>
  props.open || runningCount.value > 0 || failedCount.value > 0 || warningCount.value > 0,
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
    v-if="visible"
    class="model-load-queue"
    aria-labelledby="load-queue-title"
  >
    <input
      ref="dependencyInput"
      class="model-load-queue__file-input"
      type="file"
      multiple
      aria-label="选择要补齐的依赖文件"
      :disabled="actionsDisabled"
      @change="handleDependencies"
      @cancel="pendingSupplement = null"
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
        <span
          v-if="warningCount > 0"
          class="is-warning"
        >
          {{ warningCount }} 项有警告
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
        暂无加载任务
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
              v-if="canSupplement(item)"
              name="supplement-dependencies"
              type="button"
              :disabled="actionsDisabled"
              @click="chooseDependencies(item)"
            >
              补齐依赖并重试
            </button>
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
            :open="canSupplement(item)"
          >
            <summary>
              {{ canSupplement(item) ? '需要补齐依赖文件' : item.error !== null ? '查看错误' : '查看警告' }}
            </summary>
            <p v-if="item.error !== null">
              <strong>{{ canSupplement(item) ? '当前发现缺少本地依赖文件。' : item.error.userMessage }}</strong>
              <span v-if="errorResourcePath(item)">
                资源：{{ errorResourcePath(item) }}
              </span>
            </p>
            <p v-if="canSupplement(item)">
              点击“补齐依赖并重试”，选择缺少的 .bin、.mtl 或纹理文件，可多选。
              新文件仅用于当前任务，已有路径不会被覆盖；若仍提示缺失，可继续补齐。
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

<style scoped>
.model-load-queue__metrics .is-warning {
  color: var(--editor-accent, #b94925);
}
</style>
