<script setup lang="ts">
import { computed, useId } from 'vue'

import type {
  OptimizationDisplay,
  OptimizationParameters,
  OptimizationState,
  OptimizationStatistics,
  OptimizationView,
} from '@/types/optimization'

import EditorIcon from './EditorIcon.vue'

const props = defineProps<{
  state: OptimizationState
  parameters: OptimizationParameters
}>()

const emit = defineEmits<{
  start: []
  'parameters-change': [patch: Partial<OptimizationParameters>]
  'view-change': [view: OptimizationView]
  'display-change': [display: OptimizationDisplay]
  apply: []
  download: []
  close: []
  'refresh-service': []
}>()

const id = useId()
const preparing = computed(() => ['connecting', 'freezing'].includes(props.state.status))
const working = computed(() => preparing.value || props.state.status === 'running')
const hasBaseline = computed(() => props.state.baselineRevision !== null)
const canUseResult = computed(() => props.state.status === 'ready' && props.state.result !== null)
const parametersDisabled = computed(() => !props.state.eligible || preparing.value || props.state.status === 'stale')
const startLabel = computed(() => props.state.status === 'stale'
  ? '重建基线'
  : props.state.status === 'error' ? '重试预览' : '开始优化')
const sizeChange = computed(() => {
  if (!props.state.result || !props.state.baselineBytes) return null
  return (props.state.result.byteLength / props.state.baselineBytes - 1) * 100
})
const stageLabels: Record<string, string> = {
  queued: '等待优化', reading: '读取基线', geometry: '优化几何',
  textures: '处理纹理', encoding: '编码 GLB', verifying: '验证产物', completed: '预览就绪',
}
const stageLabel = computed(() => stageLabels[props.state.stage] ?? (props.state.stage || '正在生成预览'))

const views: { value: OptimizationView; label: string }[] = [
  { value: 'original', label: '原始' },
  { value: 'result', label: '优化后' },
  { value: 'split', label: '对比' },
]
const displays: { value: OptimizationDisplay; label: string }[] = [
  { value: 'material', label: '材质' },
  { value: 'wireframe', label: '线框' },
  { value: 'vertices', label: '顶点' },
]
const statisticRows: { key: keyof OptimizationStatistics; label: string; bytes?: boolean }[] = [
  { key: 'vertices', label: '顶点' },
  { key: 'triangles', label: '三角面' },
  { key: 'points', label: '点' },
  { key: 'lines', label: '线段' },
  { key: 'materials', label: '材质' },
  { key: 'textures', label: '纹理' },
  { key: 'textureBytes', label: '纹理体积', bytes: true },
]

function formatBytes(value: number | null): string {
  if (value === null) return '—'
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(2)} MB`
}

function updateNumber(
  key: keyof OptimizationParameters,
  event: Event,
  minimum: number,
  maximum: number,
  divisor = 1,
): void {
  const input = event.target as HTMLInputElement
  if (input.value.trim() === '') return
  const value = Number(input.value)
  if (!Number.isFinite(value)) return
  emit('parameters-change', { [key]: Math.max(minimum, Math.min(maximum, value)) / divisor })
}

function updateTextureFormat(event: Event): void {
  const value = (event.target as HTMLSelectElement).value
  if (value === 'keep' || value === 'webp' || (value === 'ktx2' && props.state.ktx2Available)) {
    emit('parameters-change', { textureFormat: value })
  }
}

function updateKtx2Mode(event: Event): void {
  const value = (event.target as HTMLSelectElement).value
  if (value === 'uastc' || value === 'etc1s') emit('parameters-change', { ktx2Mode: value })
}
</script>

<template>
  <section
    class="optimization-panel"
    aria-label="模型优化"
    data-testid="optimization-panel"
  >
    <header class="optimization-panel__header">
      <div class="optimization-panel__heading">
        <span class="optimization-panel__eyebrow">sharpGLTF</span>
        <strong :title="state.modelName">{{ state.modelName || '选择 GLB / glTF 模型' }}</strong>
      </div>
      <button
        class="optimization-panel__icon-button"
        type="button"
        aria-label="检查优化服务"
        title="检查本机优化服务"
        :disabled="working"
        @click="emit('refresh-service')"
      >
        <EditorIcon name="reset" />
      </button>
    </header>

    <div class="optimization-panel__body">
      <div
        v-if="working"
        class="optimization-panel__notice optimization-panel__progress"
        role="status"
        aria-live="polite"
      >
        <span
          class="optimization-panel__spinner"
          aria-hidden="true"
        />
        <span>{{ stageLabel }}</span>
      </div>
      <div
        v-else-if="state.status === 'stale'"
        class="optimization-panel__notice optimization-panel__notice--warning"
        role="status"
      >
        模型已修改，请重建基线。
      </div>
      <div
        v-else-if="state.error"
        class="optimization-panel__notice optimization-panel__notice--error"
        role="alert"
      >
        {{ state.error }}
      </div>
      <p
        v-else-if="!state.eligible"
        class="optimization-panel__empty"
      >
        {{ state.unavailableReason || '选择一个 GLB / glTF 模型后开始。' }}
      </p>

      <div
        v-if="hasBaseline"
        class="optimization-panel__preview-controls"
      >
        <div
          class="optimization-panel__segments"
          role="group"
          aria-label="优化预览视图"
        >
          <button
            v-for="view in views"
            :key="view.value"
            type="button"
            :aria-pressed="state.view === view.value"
            :disabled="state.applied || (view.value !== 'original' && !canUseResult)"
            @click="emit('view-change', view.value)"
          >
            {{ view.label }}
          </button>
        </div>
        <div
          class="optimization-panel__segments optimization-panel__segments--subtle"
          role="group"
          aria-label="优化显示模式"
        >
          <button
            v-for="display in displays"
            :key="display.value"
            type="button"
            :aria-pressed="state.display === display.value"
            :disabled="state.applied || !canUseResult"
            @click="emit('display-change', display.value)"
          >
            {{ display.label }}
          </button>
        </div>
      </div>

      <fieldset
        v-if="state.eligible || hasBaseline"
        class="optimization-panel__parameters"
        :disabled="parametersDisabled"
      >
        <legend class="optimization-panel__sr-only">
          优化参数
        </legend>
        <div class="optimization-panel__section">
          <div class="optimization-panel__label-row">
            <label :for="`${id}-ratio`">三角面保留</label>
            <output :for="`${id}-ratio`">{{ Math.round(parameters.simplifyRatio * 100) }}%</output>
          </div>
          <input
            :id="`${id}-ratio`"
            data-testid="optimization-ratio"
            type="range"
            min="1"
            max="100"
            step="1"
            :value="parameters.simplifyRatio * 100"
            :aria-valuetext="`${Math.round(parameters.simplifyRatio * 100)}%`"
            @input="updateNumber('simplifyRatio', $event, 1, 100, 100)"
          >
          <div
            class="optimization-panel__range-labels"
            aria-hidden="true"
          >
            <span>更少面数</span><span>保留细节</span>
          </div>

          <label class="optimization-panel__checkbox">
            <span>Draco 压缩</span>
            <input
              type="checkbox"
              :checked="parameters.dracoEnabled"
              @change="emit('parameters-change', { dracoEnabled: ($event.target as HTMLInputElement).checked })"
            >
          </label>
          <label
            v-if="parameters.dracoEnabled"
            class="optimization-panel__field"
          >
            <span>位置精度</span>
            <span class="optimization-panel__number-with-unit">
              <input
                type="number"
                min="8"
                max="20"
                step="1"
                aria-label="Draco 位置精度"
                :value="parameters.dracoPositionBits"
                @change="updateNumber('dracoPositionBits', $event, 8, 20)"
              >
              <span>bit</span>
            </span>
          </label>
        </div>

        <div class="optimization-panel__section">
          <label class="optimization-panel__field">
            <span>纹理</span>
            <select
              aria-label="纹理格式"
              :value="parameters.textureFormat"
              @change="updateTextureFormat"
            >
              <option value="keep">保持基线</option>
              <option value="webp">WebP</option>
              <option
                value="ktx2"
                :disabled="!state.ktx2Available"
              >KTX2</option>
            </select>
          </label>
          <p
            v-if="!state.ktx2Available"
            class="optimization-panel__hint"
          >
            KTX2 编码器未就绪
          </p>
          <template v-if="parameters.textureFormat !== 'keep'">
            <label class="optimization-panel__field">
              <span>最大尺寸</span>
              <select
                aria-label="纹理最大尺寸"
                :value="parameters.textureMaxSize"
                @change="updateNumber('textureMaxSize', $event, 128, 8192)"
              >
                <option
                  v-for="size in [128, 256, 512, 1024, 2048, 4096, 8192]"
                  :key="size"
                  :value="size"
                >
                  {{ size }} px
                </option>
              </select>
            </label>
            <label
              v-if="parameters.textureFormat === 'ktx2'"
              class="optimization-panel__field"
            >
              <span>KTX2 模式</span>
              <select
                aria-label="KTX2 模式"
                :value="parameters.ktx2Mode"
                @change="updateKtx2Mode"
              >
                <option value="uastc">UASTC · 高保真</option>
                <option value="etc1s">ETC1S · 小体积</option>
              </select>
            </label>
            <div class="optimization-panel__label-row optimization-panel__quality">
              <label :for="`${id}-quality`">编码质量</label>
              <output :for="`${id}-quality`">{{ parameters.textureFormat === 'ktx2' ? parameters.ktx2Quality : parameters.textureQuality }}</output>
            </div>
            <input
              :id="`${id}-quality`"
              type="range"
              min="1"
              :max="parameters.textureFormat === 'ktx2' ? 255 : 100"
              step="1"
              :value="parameters.textureFormat === 'ktx2' ? parameters.ktx2Quality : parameters.textureQuality"
              @input="updateNumber(parameters.textureFormat === 'ktx2' ? 'ktx2Quality' : 'textureQuality', $event, 1, parameters.textureFormat === 'ktx2' ? 255 : 100)"
            >
          </template>
        </div>

        <details class="optimization-panel__advanced">
          <summary>高级参数</summary>
          <label class="optimization-panel__field">
            <span>简化误差</span>
            <input
              type="number"
              aria-label="简化误差"
              min="0"
              max="1"
              step="0.001"
              :value="parameters.simplifyError"
              @change="updateNumber('simplifyError', $event, 0, 1)"
            >
          </label>
          <label class="optimization-panel__field">
            <span>简化顶点门槛</span>
            <input
              type="number"
              aria-label="简化顶点门槛"
              min="0"
              max="10000000"
              step="1"
              :value="parameters.minPoints"
              @change="updateNumber('minPoints', $event, 0, 10000000)"
            >
          </label>
          <label class="optimization-panel__field">
            <span>焊接容差</span>
            <input
              type="number"
              aria-label="焊接容差"
              min="0"
              max="0.1"
              step="0.001"
              :value="parameters.weldTolerance"
              @change="updateNumber('weldTolerance', $event, 0, 0.1)"
            >
          </label>
        </details>
      </fieldset>

      <section
        v-if="state.result"
        class="optimization-panel__result"
        aria-label="优化前后统计"
      >
        <div class="optimization-panel__size-row">
          <span>GLB</span>
          <span class="optimization-panel__size-values">
            <span>{{ formatBytes(state.baselineBytes) }}</span>
            <span aria-hidden="true">→</span>
            <strong>{{ formatBytes(state.result.byteLength) }}</strong>
          </span>
          <span
            v-if="sizeChange !== null"
            class="optimization-panel__delta"
            :class="{ 'is-reduced': sizeChange < 0, 'is-increased': sizeChange > 0 }"
          >
            {{ sizeChange > 0 ? '+' : '' }}{{ sizeChange.toFixed(1) }}%
          </span>
        </div>
        <table>
          <caption class="optimization-panel__sr-only">
            固定基线与当前优化结果
          </caption>
          <thead>
            <tr>
              <th scope="col">
                统计
              </th><th scope="col">
                基线
              </th><th scope="col">
                优化后
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in statisticRows"
              :key="row.key"
            >
              <th scope="row">
                {{ row.label }}
              </th>
              <td>{{ row.bytes ? formatBytes(state.result.before[row.key]) : state.result.before[row.key].toLocaleString('zh-CN') }}</td>
              <td :class="{ 'is-reduced': state.result.after[row.key] < state.result.before[row.key] }">
                {{ row.bytes ? formatBytes(state.result.after[row.key]) : state.result.after[row.key].toLocaleString('zh-CN') }}
              </td>
            </tr>
          </tbody>
        </table>
        <details
          v-if="state.result.warnings.length"
          class="optimization-panel__warnings"
        >
          <summary>处理提示 · {{ state.result.warnings.length }}</summary>
          <ul>
            <li
              v-for="(warning, index) in state.result.warnings"
              :key="index"
            >
              {{ warning }}
            </li>
          </ul>
        </details>
      </section>
    </div>

    <footer class="optimization-panel__footer">
      <template v-if="canUseResult">
        <button
          class="optimization-panel__primary"
          type="button"
          :disabled="state.applied"
          @click="emit('apply')"
        >
          {{ state.applied ? '已应用' : '应用到模型' }}
        </button>
        <button
          type="button"
          title="下载当前预览对应的 GLB 文件"
          @click="emit('download')"
        >
          <EditorIcon name="download" />
          下载 GLB
        </button>
      </template>
      <template v-else>
        <button
          class="optimization-panel__primary"
          type="button"
          :disabled="!state.eligible || working"
          @click="emit('start')"
        >
          {{ working ? '正在处理…' : startLabel }}
        </button>
        <button
          type="button"
          disabled
        >
          下载 GLB
        </button>
      </template>
      <div
        v-if="hasBaseline || working"
        class="optimization-panel__session-actions"
      >
        <button
          v-if="canUseResult"
          type="button"
          @click="emit('start')"
        >
          重建基线
        </button>
        <button
          type="button"
          @click="emit('close')"
        >
          {{ working ? '取消预览' : '结束预览' }}
        </button>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.optimization-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--editor-text);
  background: var(--editor-panel);
  font-size: 12px;
}

.optimization-panel__header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px;
  border-bottom: 1px solid var(--editor-border);
}

.optimization-panel__heading { flex: 1; min-width: 0; }
.optimization-panel__eyebrow { display: block; margin-bottom: 4px; color: var(--editor-text-muted); font: 10px 'IBM Plex Mono', monospace; letter-spacing: 0.06em; }
.optimization-panel__heading strong { display: block; overflow: hidden; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
.optimization-panel__body { flex: 1; min-height: 0; overflow: auto; scrollbar-gutter: stable; }
.optimization-panel button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 32px; padding: 5px 10px; border: 1px solid var(--editor-border); border-radius: 5px; background: transparent; cursor: pointer; }
.optimization-panel button:hover:not(:disabled) { border-color: var(--editor-border-strong); background: var(--editor-panel-raised); }
.optimization-panel button:disabled { opacity: 0.45; cursor: not-allowed; }
.optimization-panel .optimization-panel__icon-button { width: 30px; min-height: 30px; padding: 4px; border-color: transparent; color: var(--editor-text-muted); }
.optimization-panel__notice { display: flex; align-items: flex-start; gap: 8px; margin: 12px 16px 0; padding: 9px 10px; border-left: 2px solid var(--editor-accent); background: var(--editor-accent-soft); line-height: 1.6; overflow-wrap: anywhere; }
.optimization-panel__notice--error { border-left-color: var(--editor-red); color: var(--editor-red); }
.optimization-panel__notice--warning { border-left-color: var(--editor-amber); color: var(--editor-amber); }
.optimization-panel__progress { align-items: center; }
.optimization-panel__spinner { flex: 0 0 auto; width: 12px; height: 12px; border: 1.5px solid var(--editor-border-strong); border-top-color: var(--editor-accent); border-radius: 50%; animation: optimization-spin 1s linear infinite; }
.optimization-panel__empty { margin: 16px; color: var(--editor-text-muted); line-height: 1.6; }
.optimization-panel__preview-controls { display: grid; gap: 6px; padding: 14px 16px 0; }
.optimization-panel__segments { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); padding: 3px; border: 1px solid var(--editor-border); border-radius: 6px; }
.optimization-panel__segments button { min-height: 27px; padding: 3px; border-color: transparent; color: var(--editor-text-muted); }
.optimization-panel__segments button[aria-pressed='true'] { background: var(--editor-accent-soft); color: var(--editor-accent); }
.optimization-panel__segments--subtle { border: 0; }
.optimization-panel__segments--subtle button[aria-pressed='true'] { background: var(--editor-panel-raised); color: var(--editor-text); }
.optimization-panel__parameters { min-width: 0; margin: 0; padding: 0; border: 0; }
.optimization-panel__parameters:disabled { opacity: 0.55; }
.optimization-panel__section { display: grid; gap: 12px; margin: 0 16px; padding: 17px 0; border-bottom: 1px solid var(--editor-border); }
.optimization-panel__label-row, .optimization-panel__field, .optimization-panel__checkbox { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-width: 0; }
.optimization-panel__label-row output { color: var(--editor-accent); font-family: 'IBM Plex Mono', monospace; }
.optimization-panel input[type='range'] { display: block; width: 100%; margin: 0; accent-color: var(--editor-accent); cursor: pointer; }
.optimization-panel__range-labels { display: flex; justify-content: space-between; margin-top: -5px; color: var(--editor-text-muted); font-size: 10px; }
.optimization-panel__checkbox input { width: 15px; height: 15px; margin: 0; accent-color: var(--editor-accent); }
.optimization-panel__field > span:first-child { flex: 1; }
.optimization-panel__field select, .optimization-panel__field input[type='number'] { width: 140px; min-width: 0; height: 29px; padding: 4px 7px; border: 1px solid var(--editor-border); border-radius: 4px; background: var(--editor-panel); color: var(--editor-text); }
.optimization-panel__field input[type='number'] { font-family: 'IBM Plex Mono', monospace; font-size: 11px; }
.optimization-panel__field select:focus-visible { outline: 2px solid var(--editor-focus); outline-offset: -2px; }
.optimization-panel__number-with-unit { display: flex; align-items: center; width: 140px; gap: 7px; color: var(--editor-text-muted); }
.optimization-panel__number-with-unit input { flex: 1; }
.optimization-panel__hint { margin: -6px 0 0; color: var(--editor-text-muted); font-size: 10px; }
.optimization-panel__quality { margin-top: 2px; }
.optimization-panel__advanced { margin: 0 16px; padding: 13px 0; border-bottom: 1px solid var(--editor-border); }
.optimization-panel summary { color: var(--editor-text-muted); cursor: pointer; }
.optimization-panel__advanced[open] summary { margin-bottom: 14px; }
.optimization-panel__advanced .optimization-panel__field + .optimization-panel__field { margin-top: 10px; }
.optimization-panel__result { padding: 16px; }
.optimization-panel__size-row { display: flex; align-items: baseline; flex-wrap: wrap; gap: 8px; padding-bottom: 12px; }
.optimization-panel__size-row > span:first-child { color: var(--editor-text-muted); font-size: 10px; }
.optimization-panel__size-values { display: inline-flex; align-items: baseline; gap: 7px; font: 11px 'IBM Plex Mono', monospace; }
.optimization-panel__size-values > span { color: var(--editor-text-muted); }
.optimization-panel__size-values strong { font-weight: 500; }
.optimization-panel__delta { margin-left: auto; font: 11px 'IBM Plex Mono', monospace; }
.optimization-panel .is-reduced { color: var(--editor-green); }
.optimization-panel .is-increased { color: var(--editor-amber); }
.optimization-panel table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.optimization-panel th, .optimization-panel td { padding: 5px 0; text-align: right; font-weight: 400; }
.optimization-panel th:first-child { text-align: left; }
.optimization-panel thead th { padding-bottom: 8px; border-bottom: 1px solid var(--editor-border); color: var(--editor-text-muted); font-size: 10px; }
.optimization-panel tbody th { color: var(--editor-text-muted); }
.optimization-panel tbody td { font: 11px 'IBM Plex Mono', monospace; }
.optimization-panel__warnings { margin-top: 12px; font-size: 11px; }
.optimization-panel__warnings ul { margin: 8px 0 0; padding-left: 16px; color: var(--editor-text-muted); line-height: 1.6; overflow-wrap: anywhere; }
.optimization-panel__footer { display: grid; flex: 0 0 auto; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; padding: 12px 16px; border-top: 1px solid var(--editor-border); }
.optimization-panel .optimization-panel__primary { border-color: var(--editor-accent); background: var(--editor-accent); color: #fffaf6; }
.optimization-panel .optimization-panel__primary:hover:not(:disabled) { border-color: var(--editor-accent); background: var(--editor-accent); filter: brightness(0.94); }
.optimization-panel__footer .editor-icon { width: 14px; height: 14px; }
.optimization-panel__session-actions { display: flex; grid-column: 1 / -1; justify-content: flex-end; gap: 10px; }
.optimization-panel__session-actions button { min-height: 24px; padding: 0; border-color: transparent; color: var(--editor-text-muted); font-size: 11px; }
.optimization-panel__sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip-path: inset(50%); }
@keyframes optimization-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .optimization-panel__spinner { animation: none; } }
</style>
