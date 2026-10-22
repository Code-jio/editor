import { VIRTUAL_TREE_NODE_COUNT } from '@/config/performance'
import type {
  ModelView,
  ObjectUuid,
  SceneTreeNodeDto,
} from '@/types/editor'

export const SCENE_TREE_ROOT_KEY = 'editor-scene-root'

export type SceneTreeComponent = 'tree' | 'tree-v2'

export interface SceneTreeProjection {
  nodes: SceneTreeNodeDto[]
  objectNodeCount: number
  treeComponent: SceneTreeComponent
  defaultExpandedKeys: string[]
}

export interface SceneTreeSearchResult {
  matchedKeys: Set<string>
  visibleKeys: Set<string>
  expandedKeys: Set<string>
}

interface ProjectionFrame {
  object: ModelView['root']
  parent: SceneTreeNodeDto
  parentKey: string
  model: Readonly<ModelView>
  isModelRoot: boolean
  labelOverride?: string
  visited: Set<ModelView['root']>
}

interface SearchFrame {
  node: SceneTreeNodeDto
  isExit: boolean
}

function normalizeSearchText(value: string): string {
  return value.toLowerCase()
}

function getObjectType(object: ModelView['root']): string {
  const type = object.type.trim()
  return type.length > 0 ? type : 'Object3D'
}

function getBaseLabel(object: ModelView['root']): string {
  const name = object.name.trim()
  return name.length > 0 ? name : `<未命名 ${getObjectType(object)}>`
}

function getRootIdentity(model: Readonly<ModelView>): string {
  return normalizeSearchText(getModelRootLabel(model))
}

function getModelRootLabel(model: Readonly<ModelView>): string {
  // A unit-conversion parent intentionally has no animation binding name.
  return model.source.units !== undefined && model.root.name.trim().length === 0
    ? model.source.fileName
    : getBaseLabel(model.root)
}

function getRootLabels(
  models: readonly Readonly<ModelView>[],
): Map<ModelView['root'], string> {
  const duplicateCounts = new Map<string, number>()

  for (const model of models) {
    const identity = getRootIdentity(model)
    duplicateCounts.set(identity, (duplicateCounts.get(identity) ?? 0) + 1)
  }

  const labels = new Map<ModelView['root'], string>()

  for (const model of models) {
    const baseLabel = getModelRootLabel(model)
    const hasDuplicate = (duplicateCounts.get(getRootIdentity(model)) ?? 0) > 1
    labels.set(
      model.root,
      hasDuplicate ? `${baseLabel} (${model.instanceOrdinal})` : baseLabel,
    )
  }

  return labels
}

function createSearchableText(
  label: string,
  objectType: string,
  sourceName: string,
  userDataKeys: readonly string[],
): string {
  return normalizeSearchText(
    [label, objectType, sourceName, ...userDataKeys].join(' '),
  )
}

function createObjectNode(frame: ProjectionFrame): SceneTreeNodeDto {
  const userDataKeys = Object.keys(frame.object.userData)
  const objectType = getObjectType(frame.object)
  const label = frame.labelOverride ?? getBaseLabel(frame.object)
  const isDirtyModel =
    frame.model.contentRevision !== frame.model.exportedRevision

  const node: SceneTreeNodeDto = {
    key: frame.object.uuid,
    kind: 'object',
    modelId: frame.model.modelId,
    objectUuid: frame.object.uuid as ObjectUuid,
    parentKey: frame.parentKey,
    label,
    sourceName: frame.model.source.fileName,
    objectType,
    userDataKeyCount: userDataKeys.length,
    hasUserData: userDataKeys.length > 0,
    isModelRoot: frame.isModelRoot,
    isDirtyModel,
    searchableText: createSearchableText(
      label,
      objectType,
      frame.model.source.fileName,
      userDataKeys,
    ),
    children: [],
  }

  if (frame.isModelRoot) {
    node.sourceFormat = frame.model.source.format
    node.sourceByteLength = frame.model.source.byteLength
    node.modelStatistics = { ...frame.model.statistics }
  }

  return node
}

function createVirtualRoot(): SceneTreeNodeDto {
  return {
    key: SCENE_TREE_ROOT_KEY,
    kind: 'virtual-root',
    label: '场景',
    userDataKeyCount: 0,
    hasUserData: false,
    isModelRoot: false,
    isDirtyModel: false,
    searchableText: '场景 scene',
    children: [],
  }
}

export function projectSceneTree(
  models: readonly Readonly<ModelView>[],
): SceneTreeProjection {
  const virtualRoot = createVirtualRoot()
  const rootLabels = getRootLabels(models)
  const pending: ProjectionFrame[] = []
  const defaultExpandedKeys = [SCENE_TREE_ROOT_KEY]
  let objectNodeCount = 0

  for (let index = models.length - 1; index >= 0; index -= 1) {
    const model = models[index]

    if (model === undefined) {
      continue
    }

    pending.push({
      object: model.root,
      parent: virtualRoot,
      parentKey: SCENE_TREE_ROOT_KEY,
      model,
      isModelRoot: true,
      labelOverride: rootLabels.get(model.root),
      visited: new Set(),
    })
  }

  while (pending.length > 0) {
    const frame = pending.pop()

    if (frame === undefined || frame.visited.has(frame.object)) {
      continue
    }

    frame.visited.add(frame.object)
    const node = createObjectNode(frame)
    frame.parent.children.push(node)
    objectNodeCount += 1

    if (frame.isModelRoot) {
      defaultExpandedKeys.push(node.key)
    }

    for (let index = frame.object.children.length - 1; index >= 0; index -= 1) {
      const child = frame.object.children[index]

      if (child === undefined) {
        continue
      }

      pending.push({
        object: child,
        parent: node,
        parentKey: node.key,
        model: frame.model,
        isModelRoot: false,
        visited: frame.visited,
      })
    }
  }

  return {
    nodes: [virtualRoot],
    objectNodeCount,
    treeComponent:
      objectNodeCount < VIRTUAL_TREE_NODE_COUNT ? 'tree' : 'tree-v2',
    defaultExpandedKeys,
  }
}

export function searchSceneTree(
  nodes: readonly SceneTreeNodeDto[],
  query: string,
): SceneTreeSearchResult {
  const normalizedQuery = normalizeSearchText(query.trim())
  const matchedKeys = new Set<string>()
  const visibleKeys = new Set<string>()
  const expandedKeys = new Set<string>()
  const pending = [...nodes].reverse()

  if (normalizedQuery.length === 0) {
    while (pending.length > 0) {
      const node = pending.pop()

      if (node === undefined) {
        continue
      }

      visibleKeys.add(node.key)

      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        const child = node.children[index]

        if (child !== undefined) {
          pending.push(child)
        }
      }
    }

    return {
      matchedKeys,
      visibleKeys,
      expandedKeys,
    }
  }

  const searchFrames: SearchFrame[] = pending.map((node) => ({
    node,
    isExit: false,
  }))

  while (searchFrames.length > 0) {
    const frame = searchFrames.pop()

    if (frame === undefined) {
      continue
    }

    if (!frame.isExit) {
      searchFrames.push({
        node: frame.node,
        isExit: true,
      })

      for (
        let index = frame.node.children.length - 1;
        index >= 0;
        index -= 1
      ) {
        const child = frame.node.children[index]

        if (child !== undefined) {
          searchFrames.push({
            node: child,
            isExit: false,
          })
        }
      }

      continue
    }

    const isDirectMatch =
      frame.node.searchableText.includes(normalizedQuery)
    const hasMatchingDescendant = frame.node.children.some(
      (child) => visibleKeys.has(child.key),
    )

    if (isDirectMatch) {
      matchedKeys.add(frame.node.key)
    }

    if (isDirectMatch || hasMatchingDescendant) {
      visibleKeys.add(frame.node.key)
    }

    if (hasMatchingDescendant) {
      expandedKeys.add(frame.node.key)
    }
  }

  return {
    matchedKeys,
    visibleKeys,
    expandedKeys,
  }
}
