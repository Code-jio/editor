<script setup lang="ts">
import {
  ElInput,
  ElTree,
  ElTreeV2,
  type TreeInstance,
  type TreeNodeData,
  type TreeV2Instance,
} from 'element-plus'
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue'

import { VIRTUAL_TREE_NODE_COUNT } from '@/config/performance'
import type {
  ModelId,
  ObjectUuid,
  SceneTreeNodeDto,
} from '@/types/editor'
import { searchSceneTree } from '@/utils/sceneTree'

interface StandardTreeNode {
  expanded: boolean
  expand(): void
  collapse(): void
}

interface NodeDepthFrame {
  node: SceneTreeNodeDto
  depth: number
}

interface FlattenedSceneTreeNode extends SceneTreeNodeDto {
  flattenedDepth: number
}

const VIRTUAL_TREE_SAFE_MAX_DEPTH = 256
const VIRTUAL_TREE_MAX_VISUAL_INDENT = 12

const props = withDefaults(
  defineProps<{
    nodes: readonly SceneTreeNodeDto[]
    selectedKey: string | null
    searchQuery?: string
    expandedKeys?: readonly string[]
  }>(),
  {
    searchQuery: '',
    expandedKeys: undefined,
  },
)

const emit = defineEmits<{
  'request-select': [uuid: ObjectUuid]
  'export-model': [modelId: ModelId]
  'update:search-query': [query: string]
  'update:expanded-keys': [keys: string[]]
}>()

const panelElement = ref<HTMLElement>()
const standardTree = ref<TreeInstance>()
const virtualTree = ref<TreeV2Instance>()
const virtualTreeMountKey = ref(0)
const appliedStandardExpandedKeys = new Set<string>()
let componentMounted = false

function walkNodes(
  visitor: (node: SceneTreeNodeDto) => void,
): void {
  const pending = [...props.nodes].reverse()

  while (pending.length > 0) {
    const node = pending.pop()

    if (node === undefined) {
      continue
    }

    visitor(node)

    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      const child = node.children[index]

      if (child !== undefined) {
        pending.push(child)
      }
    }
  }
}

function getDefaultExpandedKeys(): string[] {
  const keys: string[] = []

  walkNodes((node) => {
    if (node.kind === 'virtual-root' || node.isModelRoot) {
      keys.push(node.key)
    }
  })

  return keys
}

function makeInitialExpandedKeys(): Set<string> {
  return new Set(props.expandedKeys ?? getDefaultExpandedKeys())
}

const internalExpandedKeys = ref(makeInitialExpandedKeys())

const objectNodeCount = computed(() => {
  let count = 0

  walkNodes((node) => {
    if (node.kind === 'object') {
      count += 1
    }
  })

  return count
})

const usesVirtualTree = computed(
  () => objectNodeCount.value >= VIRTUAL_TREE_NODE_COUNT,
)

const treeData = computed<SceneTreeNodeDto[]>(() => [...props.nodes])

function exceedsVirtualTreeSafeDepth(): boolean {
  const pending: NodeDepthFrame[] = props.nodes.map((node) => ({
    node,
    depth: 0,
  }))
  const visited = new Set<SceneTreeNodeDto>()

  while (pending.length > 0) {
    const frame = pending.pop()

    if (frame === undefined || visited.has(frame.node)) {
      continue
    }

    if (frame.depth > VIRTUAL_TREE_SAFE_MAX_DEPTH) {
      return true
    }

    visited.add(frame.node)

    for (
      let index = frame.node.children.length - 1;
      index >= 0;
      index -= 1
    ) {
      const child = frame.node.children[index]

      if (child !== undefined) {
        pending.push({
          node: child,
          depth: frame.depth + 1,
        })
      }
    }
  }

  return false
}

const usesFlattenedVirtualTree = computed(
  () => usesVirtualTree.value && exceedsVirtualTreeSafeDepth(),
)

function flattenVirtualTree(): FlattenedSceneTreeNode[] {
  const flattened: FlattenedSceneTreeNode[] = []
  const pending: NodeDepthFrame[] = []
  const visited = new Set<SceneTreeNodeDto>()

  for (let index = props.nodes.length - 1; index >= 0; index -= 1) {
    const node = props.nodes[index]

    if (node !== undefined) {
      pending.push({ node, depth: 0 })
    }
  }

  while (pending.length > 0) {
    const frame = pending.pop()

    if (frame === undefined || visited.has(frame.node)) {
      continue
    }

    visited.add(frame.node)
    flattened.push({
      ...frame.node,
      children: [],
      flattenedDepth: frame.depth,
    })

    for (
      let index = frame.node.children.length - 1;
      index >= 0;
      index -= 1
    ) {
      const child = frame.node.children[index]

      if (child !== undefined) {
        pending.push({
          node: child,
          depth: frame.depth + 1,
        })
      }
    }
  }

  return flattened
}

const virtualTreeData = computed<SceneTreeNodeDto[]>(() =>
  usesFlattenedVirtualTree.value ? flattenVirtualTree() : treeData.value,
)

const searchResult = computed(() =>
  searchSceneTree(props.nodes, props.searchQuery),
)

const effectiveExpandedKeys = computed(() => {
  const keys = new Set(internalExpandedKeys.value)

  if (props.searchQuery.trim().length > 0) {
    for (const key of searchResult.value.expandedKeys) {
      keys.add(key)
    }
  }

  return [...keys]
})

const parentKeyByKey = computed(() => {
  const parents = new Map<string, string>()

  walkNodes((node) => {
    if (node.parentKey !== undefined) {
      parents.set(node.key, node.parentKey)
    }
  })

  return parents
})

function findAncestors(key: string): string[] {
  const ancestors: string[] = []
  const visited = new Set<string>([key])
  let parentKey = parentKeyByKey.value.get(key)

  while (parentKey !== undefined && !visited.has(parentKey)) {
    ancestors.push(parentKey)
    visited.add(parentKey)
    parentKey = parentKeyByKey.value.get(parentKey)
  }

  return ancestors
}

function updateExpandedKeys(
  updater: (keys: Set<string>) => void,
  notify = true,
): void {
  const nextKeys = new Set(internalExpandedKeys.value)
  updater(nextKeys)
  internalExpandedKeys.value = nextKeys

  if (notify) {
    emit('update:expanded-keys', [...nextKeys])
  }
}

function ensureSelectedAncestors(key: string): void {
  const ancestors = findAncestors(key)
  let changed = false

  updateExpandedKeys((keys) => {
    for (const ancestor of ancestors) {
      if (!keys.has(ancestor)) {
        keys.add(ancestor)
        changed = true
      }
    }
  }, false)

  if (changed) {
    emit('update:expanded-keys', [...internalExpandedKeys.value])
  }
}

function applyStandardExpandedKeys(keys: readonly string[]): void {
  const controller = standardTree.value

  if (controller === undefined) {
    return
  }

  const targetKeys = new Set(keys)

  for (const key of appliedStandardExpandedKeys) {
    if (targetKeys.has(key)) {
      continue
    }

    const node = controller.getNode(key) as StandardTreeNode | undefined
    node?.collapse()
  }

  for (const key of targetKeys) {
    const node = controller.getNode(key) as StandardTreeNode | undefined

    if (node !== undefined && !node.expanded) {
      node.expand()
    }
  }

  appliedStandardExpandedKeys.clear()
  for (const key of targetKeys) {
    appliedStandardExpandedKeys.add(key)
  }
}

function revealStandardNode(key: string): void {
  const rows = panelElement.value?.querySelectorAll<HTMLElement>(
    '[data-tree-key]',
  )
  const row = [...(rows ?? [])].find(
    (candidate) => candidate.dataset.treeKey === key,
  )
  const treeNode = row?.closest<HTMLElement>('.el-tree-node')

  treeNode?.scrollIntoView?.({
    block: 'nearest',
    inline: 'nearest',
  })
}

function filterStandardNode(
  _query: unknown,
  data: TreeNodeData,
): boolean {
  return searchResult.value.visibleKeys.has(String(data.key))
}

function filterVirtualNode(
  _query: string,
  data: TreeNodeData,
): boolean {
  return searchResult.value.visibleKeys.has(String(data.key))
}

function applyVirtualTreeState(
  controller: TreeV2Instance,
  reveal: boolean,
): void {
  controller.setData(virtualTreeData.value)
  controller.filter(props.searchQuery)
  controller.setExpandedKeys(effectiveExpandedKeys.value)

  if (props.selectedKey !== null) {
    controller.setCurrentKey(props.selectedKey)
    if (reveal) {
      controller.scrollToNode(props.selectedKey, 'smart')
    }
  }
}

async function syncTreeState(reveal = false): Promise<void> {
  await nextTick()

  if (!componentMounted) {
    return
  }

  if (usesVirtualTree.value) {
    const controller = virtualTree.value

    if (controller === undefined) {
      return
    }

    applyVirtualTreeState(controller, reveal)

    if (
      props.selectedKey === null
      && controller.getCurrentKey() !== undefined
    ) {
      virtualTreeMountKey.value += 1
      await nextTick()

      if (!componentMounted || virtualTree.value === undefined) {
        return
      }

      applyVirtualTreeState(virtualTree.value, false)
    }

    return
  }

  const controller = standardTree.value

  if (controller === undefined || controller === null) {
    return
  }

  controller.filter(props.searchQuery)
  applyStandardExpandedKeys(effectiveExpandedKeys.value)
  controller.setCurrentKey(props.selectedKey)
  await nextTick()

  if (reveal && props.selectedKey !== null) {
    revealStandardNode(props.selectedKey)
  }
}

function handleNodeClick(data: TreeNodeData): void {
  const node = data as SceneTreeNodeDto

  if (node.kind === 'object' && node.objectUuid !== undefined) {
    emit('request-select', node.objectUuid)
  }

  void nextTick().then(() => syncTreeState(false))
}

function handleNodeExpand(data: TreeNodeData): void {
  const node = data as SceneTreeNodeDto

  updateExpandedKeys((keys) => {
    keys.add(node.key)
  })
}

function handleNodeCollapse(data: TreeNodeData): void {
  const node = data as SceneTreeNodeDto

  updateExpandedKeys((keys) => {
    keys.delete(node.key)
  })
}

function handleExportModel(node: SceneTreeNodeDto): void {
  if (node.isModelRoot && node.modelId !== undefined) {
    emit('export-model', node.modelId)
  }
}

function isSearchVisible(node: SceneTreeNodeDto): boolean {
  return searchResult.value.visibleKeys.has(node.key)
}

function isSearchMatch(node: SceneTreeNodeDto): boolean {
  return searchResult.value.matchedKeys.has(node.key)
}

function getFlattenedDepth(node: SceneTreeNodeDto): number | undefined {
  return (node as Partial<FlattenedSceneTreeNode>).flattenedDepth
}

function getVirtualNodeStyle(node: SceneTreeNodeDto): {
  paddingLeft: string
} | undefined {
  const depth = getFlattenedDepth(node)

  if (depth === undefined) {
    return undefined
  }

  return {
    paddingLeft: `${
      Math.min(depth, VIRTUAL_TREE_MAX_VISUAL_INDENT) * 6
    }px`,
  }
}

const numberFormatter = new Intl.NumberFormat('zh-CN')

function formatSourceBytes(bytes: number): string {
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

function modelDetailsLabel(node: SceneTreeNodeDto): string {
  const statistics = node.modelStatistics

  if (
    node.sourceFormat === undefined
    || node.sourceByteLength === undefined
    || statistics === undefined
  ) {
    return ''
  }

  return [
    `格式 ${node.sourceFormat.toUpperCase()}`,
    `文件大小 ${formatSourceBytes(node.sourceByteLength)}`,
    `节点 ${numberFormatter.format(statistics.nodeCount)}`,
    `三角面 ${numberFormatter.format(statistics.triangleCount)}`,
    `材质 ${numberFormatter.format(statistics.materialCount)}`,
    `纹理 ${numberFormatter.format(statistics.textureCount)}`,
  ].join('，')
}

function compactModelDetails(node: SceneTreeNodeDto): string {
  if (
    node.sourceFormat === undefined
    || node.sourceByteLength === undefined
  ) {
    return ''
  }

  return [
    node.sourceFormat.toUpperCase(),
    formatSourceBytes(node.sourceByteLength),
  ].join(' · ')
}

watch(
  () => props.expandedKeys,
  (keys) => {
    if (keys !== undefined) {
      internalExpandedKeys.value = new Set(keys)
      void syncTreeState(false)
    }
  },
)

watch(
  () => props.nodes,
  () => {
    const knownKeys = new Set<string>()
    walkNodes((node) => knownKeys.add(node.key))

    if (props.expandedKeys !== undefined) {
      internalExpandedKeys.value = new Set(props.expandedKeys)
    } else {
      const retained = new Set(
        [...internalExpandedKeys.value].filter((key) => knownKeys.has(key)),
      )

      for (const key of getDefaultExpandedKeys()) {
        retained.add(key)
      }

      internalExpandedKeys.value = retained
    }

    void syncTreeState(props.selectedKey !== null)
  },
  { deep: false },
)

watch(
  () => props.searchQuery,
  () => {
    void syncTreeState(false)
  },
)

watch(
  () => props.selectedKey,
  (key) => {
    if (key !== null) {
      ensureSelectedAncestors(key)
    }

    void syncTreeState(key !== null)
  },
)

watch(usesVirtualTree, () => {
  void syncTreeState(props.selectedKey !== null)
})

onMounted(() => {
  componentMounted = true

  if (props.selectedKey !== null) {
    ensureSelectedAncestors(props.selectedKey)
  }

  void syncTreeState(props.selectedKey !== null)
})

onBeforeUnmount(() => {
  componentMounted = false
})
</script>

<template>
  <section
    ref="panelElement"
    class="scene-tree-panel"
    aria-labelledby="scene-tree-title"
  >
    <header class="scene-tree-panel__header">
      <div>
        <p class="scene-tree-panel__eyebrow">
          OBJECT INDEX
        </p>
        <h2 id="scene-tree-title">
          场景结构
        </h2>
      </div>
      <output
        class="scene-tree-panel__count"
        aria-label="对象节点数量"
      >
        {{ objectNodeCount.toLocaleString('zh-CN') }}
      </output>
    </header>

    <ElInput
      :model-value="searchQuery"
      class="scene-tree-panel__search"
      aria-label="搜索场景树"
      clearable
      placeholder="名称 / 类型 / userData 键"
      @update:model-value="emit('update:search-query', String($event))"
    />

    <div class="scene-tree-panel__tree">
      <ElTreeV2
        v-if="usesVirtualTree"
        :key="virtualTreeMountKey"
        ref="virtualTree"
        :data="virtualTreeData"
        :props="{
          value: 'key',
          label: 'label',
          children: 'children',
        }"
        :height="560"
        :item-size="30"
        :default-expanded-keys="effectiveExpandedKeys"
        :current-node-key="selectedKey ?? undefined"
        :filter-method="filterVirtualNode"
        :expand-on-click-node="false"
        highlight-current
        data-testid="scene-tree-virtual"
        :data-object-count="objectNodeCount"
        :data-hierarchy-mode="
          usesFlattenedVirtualTree ? 'flattened' : 'nested'
        "
        @node-click="handleNodeClick"
        @node-expand="handleNodeExpand"
        @node-collapse="handleNodeCollapse"
      >
        <template #default="{ data }">
          <div
            class="scene-tree-node"
            :class="{
              'scene-tree-node--root': data.kind === 'virtual-root',
              'scene-tree-node--dirty': data.isDirtyModel,
            }"
            :data-tree-key="data.key"
            :data-search-visible="isSearchVisible(data)"
            :data-search-match="isSearchMatch(data)"
            :data-flattened-depth="getFlattenedDepth(data)"
            :style="getVirtualNodeStyle(data)"
          >
            <span
              v-if="usesFlattenedVirtualTree"
              class="scene-tree-node__depth"
            >
              层级 {{ getFlattenedDepth(data) }}
            </span>
            <span class="scene-tree-node__type">
              {{ data.kind === 'virtual-root' ? 'SCENE' : data.objectType }}
            </span>
            <span class="scene-tree-node__label">{{ data.label }}</span>
            <span
              v-if="data.kind === 'object'"
              class="scene-tree-node__metadata"
              :class="{ 'is-populated': data.hasUserData }"
            >
              userData {{ data.userDataKeyCount }}
            </span>
            <span
              v-if="data.isDirtyModel"
              class="scene-tree-node__dirty"
            >
              未导出
            </span>
            <span
              v-if="data.isModelRoot && data.sourceName"
              class="scene-tree-node__source"
            >
              {{ data.sourceName }}
            </span>
            <span
              v-if="
                data.isModelRoot
                  && data.sourceFormat
                  && data.sourceByteLength !== undefined
                  && data.modelStatistics
              "
              class="scene-tree-node__model-details"
              data-model-details
              tabindex="0"
              :aria-label="modelDetailsLabel(data)"
              :title="modelDetailsLabel(data)"
            >
              {{ compactModelDetails(data) }}
            </span>
            <button
              v-if="data.isModelRoot && data.modelId"
              type="button"
              class="scene-tree-node__export"
              :aria-label="`导出模型 ${data.label}`"
              @click.stop="handleExportModel(data)"
            >
              导出
            </button>
          </div>
        </template>
      </ElTreeV2>

      <ElTree
        v-else
        ref="standardTree"
        :data="treeData"
        node-key="key"
        :props="{
          label: 'label',
          children: 'children',
        }"
        :default-expanded-keys="effectiveExpandedKeys"
        :current-node-key="selectedKey ?? undefined"
        :filter-node-method="filterStandardNode"
        :expand-on-click-node="false"
        highlight-current
        data-testid="scene-tree-standard"
        :data-object-count="objectNodeCount"
        @node-click="handleNodeClick"
        @node-expand="handleNodeExpand"
        @node-collapse="handleNodeCollapse"
      >
        <template #default="{ data }">
          <div
            class="scene-tree-node"
            :class="{
              'scene-tree-node--root': data.kind === 'virtual-root',
              'scene-tree-node--dirty': data.isDirtyModel,
            }"
            :data-tree-key="data.key"
            :data-search-visible="isSearchVisible(data)"
            :data-search-match="isSearchMatch(data)"
          >
            <span class="scene-tree-node__type">
              {{ data.kind === 'virtual-root' ? 'SCENE' : data.objectType }}
            </span>
            <span class="scene-tree-node__label">{{ data.label }}</span>
            <span
              v-if="data.kind === 'object'"
              class="scene-tree-node__metadata"
              :class="{ 'is-populated': data.hasUserData }"
            >
              userData {{ data.userDataKeyCount }}
            </span>
            <span
              v-if="data.isDirtyModel"
              class="scene-tree-node__dirty"
            >
              未导出
            </span>
            <span
              v-if="data.isModelRoot && data.sourceName"
              class="scene-tree-node__source"
            >
              {{ data.sourceName }}
            </span>
            <span
              v-if="
                data.isModelRoot
                  && data.sourceFormat
                  && data.sourceByteLength !== undefined
                  && data.modelStatistics
              "
              class="scene-tree-node__model-details"
              data-model-details
              tabindex="0"
              :aria-label="modelDetailsLabel(data)"
              :title="modelDetailsLabel(data)"
            >
              {{ compactModelDetails(data) }}
            </span>
            <button
              v-if="data.isModelRoot && data.modelId"
              type="button"
              class="scene-tree-node__export"
              :aria-label="`导出模型 ${data.label}`"
              @click.stop="handleExportModel(data)"
            >
              导出
            </button>
          </div>
        </template>
      </ElTree>
    </div>
  </section>
</template>

<style scoped>
.scene-tree-panel {
  --tree-ink: var(--editor-text, #d8e2ea);
  --tree-muted: var(--editor-text-muted, #718390);
  --tree-panel: var(--editor-panel, #111820);
  --tree-panel-deep: var(--editor-panel-deep, #0b1117);
  --tree-line: var(--editor-border, #263540);
  --tree-selection: var(--editor-selection, #35c6d0);
  --tree-warning: var(--editor-warning, #e0a84d);
  display: grid;
  grid-template-rows: auto auto minmax(0, 1fr);
  min-height: 0;
  height: 100%;
  color: var(--tree-ink);
  background: var(--tree-panel);
  border-right: 1px solid var(--tree-line);
}

.scene-tree-panel__header {
  display: flex;
  align-items: end;
  justify-content: space-between;
  min-height: 58px;
  padding: 10px 12px 8px;
  border-bottom: 1px solid var(--tree-line);
}

.scene-tree-panel__eyebrow,
.scene-tree-panel__header h2 {
  margin: 0;
}

.scene-tree-panel__eyebrow {
  color: var(--tree-muted);
  font-family: "IBM Plex Mono", monospace;
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.16em;
}

.scene-tree-panel__header h2 {
  margin-top: 2px;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.04em;
}

.scene-tree-panel__count {
  color: var(--tree-selection);
  font-family: "IBM Plex Mono", monospace;
  font-size: 12px;
}

.scene-tree-panel__search {
  padding: 8px 10px;
  background: var(--tree-panel-deep);
  border-bottom: 1px solid var(--tree-line);
}

.scene-tree-panel__tree {
  min-height: 0;
  overflow: auto;
  padding: 5px 4px 10px;
}

.scene-tree-node {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  width: 100%;
  height: 28px;
  padding-right: 5px;
  overflow: hidden;
  white-space: nowrap;
}

.scene-tree-node__type,
.scene-tree-node__depth,
.scene-tree-node__metadata,
.scene-tree-node__dirty {
  flex: none;
  font-family: "IBM Plex Mono", monospace;
  font-size: 9px;
  line-height: 16px;
  letter-spacing: 0.04em;
}

.scene-tree-node__depth {
  color: var(--tree-muted);
}

.scene-tree-node__type {
  min-width: 42px;
  color: var(--tree-muted);
}

.scene-tree-node__label {
  min-width: 52px;
  overflow: hidden;
  font-size: 12px;
  text-overflow: ellipsis;
}

.scene-tree-node__metadata {
  color: var(--tree-muted);
}

.scene-tree-node__metadata.is-populated {
  color: var(--tree-selection);
}

.scene-tree-node__dirty {
  color: var(--tree-warning);
}

.scene-tree-node__source {
  min-width: 0;
  overflow: hidden;
  color: var(--tree-muted);
  font-family: "IBM Plex Mono", monospace;
  font-size: 9px;
  text-overflow: ellipsis;
}

.scene-tree-node__model-details {
  flex: none;
  max-width: 112px;
  overflow: hidden;
  color: var(--tree-muted);
  font-family: "IBM Plex Mono", monospace;
  font-size: 9px;
  text-overflow: ellipsis;
}

.scene-tree-node__model-details:focus-visible {
  color: var(--tree-ink);
  outline: 1px solid var(--tree-selection);
  outline-offset: 1px;
}

.scene-tree-node__export {
  flex: none;
  margin-left: auto;
  padding: 1px 5px;
  color: var(--tree-selection);
  font: inherit;
  font-size: 10px;
  background: transparent;
  border: 1px solid color-mix(in srgb, var(--tree-selection) 40%, transparent);
  border-radius: 2px;
  cursor: pointer;
}

.scene-tree-node__export:hover {
  background: color-mix(in srgb, var(--tree-selection) 12%, transparent);
}

.scene-tree-node__export:focus-visible {
  outline: 2px solid var(--tree-selection);
  outline-offset: 1px;
}

.scene-tree-node--root .scene-tree-node__label {
  font-weight: 600;
  letter-spacing: 0.04em;
}

.scene-tree-node[data-search-match="true"] .scene-tree-node__label {
  color: var(--tree-selection);
}

:deep(.el-input__wrapper) {
  min-height: 30px;
  background: #0d141b;
  border-radius: 2px;
  box-shadow: 0 0 0 1px var(--tree-line) inset;
}

:deep(.el-input__inner) {
  color: var(--tree-ink);
  font-family: "IBM Plex Sans", sans-serif;
  font-size: 12px;
}

:deep(.el-tree),
:deep(.el-tree-v2) {
  color: var(--tree-ink);
  background: transparent;
  --el-tree-node-hover-bg-color: #18242d;
  --el-fill-color-light: #18242d;
  --el-color-primary: var(--tree-selection);
}

:deep(.el-tree-node__content) {
  min-width: max-content;
  height: 30px;
  border-left: 2px solid transparent;
}

:deep(.el-tree--highlight-current .el-tree-node.is-current > .el-tree-node__content),
:deep(.el-tree-v2__node.is-current) {
  background: #173039;
  border-left-color: var(--tree-selection);
}

@media (prefers-reduced-motion: reduce) {
  .scene-tree-node__export {
    transition: none;
  }
}
</style>
