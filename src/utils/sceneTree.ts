import { VIRTUAL_TREE_NODE_COUNT } from '@/config/performance'
import type {
  ModelRecord,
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
  object: ModelRecord['root']
  parent: SceneTreeNodeDto
  parentKey: string
  model: Readonly<ModelRecord>
  isModelRoot: boolean
  labelOverride?: string
  visited: Set<ModelRecord['root']>
}

function getObjectType(object: ModelRecord['root']): string {
  const type = object.type.trim()
  return type.length > 0 ? type : 'Object3D'
}

function getBaseLabel(object: ModelRecord['root']): string {
  const name = object.name.trim()
  return name.length > 0 ? name : `<未命名 ${getObjectType(object)}>`
}

function getRootIdentity(model: Readonly<ModelRecord>): string {
  return [
    model.source.virtualPath.toLocaleLowerCase(),
    getBaseLabel(model.root).toLocaleLowerCase(),
  ].join('\u0000')
}

function getRootLabels(
  models: readonly Readonly<ModelRecord>[],
): Map<ModelRecord['root'], string> {
  const duplicateCounts = new Map<string, number>()

  for (const model of models) {
    const identity = getRootIdentity(model)
    duplicateCounts.set(identity, (duplicateCounts.get(identity) ?? 0) + 1)
  }

  const labels = new Map<ModelRecord['root'], string>()

  for (const model of models) {
    const baseLabel = getBaseLabel(model.root)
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
  return [label, objectType, sourceName, ...userDataKeys]
    .join(' ')
    .toLocaleLowerCase()
}

function createObjectNode(frame: ProjectionFrame): SceneTreeNodeDto {
  const userDataKeys = Object.keys(frame.object.userData)
  const objectType = getObjectType(frame.object)
  const label = frame.labelOverride ?? getBaseLabel(frame.object)
  const isDirtyModel =
    frame.model.contentRevision !== frame.model.exportedRevision

  return {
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
  models: readonly Readonly<ModelRecord>[],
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
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const matchedKeys = new Set<string>()
  const visibleKeys = new Set<string>()
  const expandedKeys = new Set<string>()
  const parentKeys = new Map<string, string | undefined>()
  const pending = [...nodes].reverse()

  while (pending.length > 0) {
    const node = pending.pop()

    if (node === undefined) {
      continue
    }

    parentKeys.set(node.key, node.parentKey)

    if (
      normalizedQuery.length > 0
      && node.searchableText.includes(normalizedQuery)
    ) {
      matchedKeys.add(node.key)
    }

    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      const child = node.children[index]

      if (child !== undefined) {
        pending.push(child)
      }
    }
  }

  if (normalizedQuery.length === 0) {
    for (const key of parentKeys.keys()) {
      visibleKeys.add(key)
    }

    return {
      matchedKeys,
      visibleKeys,
      expandedKeys,
    }
  }

  for (const matchedKey of matchedKeys) {
    visibleKeys.add(matchedKey)
    let parentKey = parentKeys.get(matchedKey)

    while (parentKey !== undefined) {
      visibleKeys.add(parentKey)
      expandedKeys.add(parentKey)
      parentKey = parentKeys.get(parentKey)
    }
  }

  return {
    matchedKeys,
    visibleKeys,
    expandedKeys,
  }
}
