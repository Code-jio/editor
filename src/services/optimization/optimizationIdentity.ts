import type { AnimationClip, Object3D } from 'three'

// Used only on temporary export clones; never written into workspace userData.
export const OPTIMIZATION_ID = '__editor_optimization_id__'

export interface OptimizationIdentity {
  nodes: Readonly<Record<string, string>>
  rootUuid: string
}

export function tagOptimizationClone(root: Object3D): void {
  root.traverse((object) => {
    if (Object.hasOwn(object.userData, OPTIMIZATION_ID)) {
      throw new Error(`对象 ${object.name || object.uuid} 使用了优化保留字段 ${OPTIMIZATION_ID}。`)
    }
    object.userData = { ...object.userData, [OPTIMIZATION_ID]: object.uuid }
  })
}

export function restoreOptimizationIdentity(
  scene: Object3D,
  associations: Map<object, { nodes?: number }>,
  identity: OptimizationIdentity,
  nodes?: readonly { extras?: Record<string, unknown> }[],
  animations: readonly AnimationClip[] = [],
): Object3D {
  const seen = new Set<string>()
  const renamed = new Map<string, string>()
  let root: Object3D | undefined
  scene.traverse((object) => {
    const index = associations.get(object)?.nodes
    const uuid = index === undefined ? undefined : identity.nodes[String(index)]
    if (uuid === undefined) return
    if (seen.has(uuid)) throw new Error('优化结果含重复对象身份，无法安全应用。')
    seen.add(uuid)
    renamed.set(object.uuid, uuid)
    object.uuid = uuid
    // GLTFLoader injects userData.name even when the user intentionally removed
    // it. For mapped editor objects, use exactly the encoded business extras.
    if (nodes !== undefined) object.userData = structuredClone(nodes[index!]?.extras ?? {})
    if (uuid === identity.rootUuid) root = object
  })
  if (root === undefined || Object.values(identity.nodes).some((uuid) => !seen.has(uuid))) {
    throw new Error('优化结果的对象身份不完整，无法安全应用。')
  }
  // The exporter adds an outer glTF scene; the actual asset root already owns
  // its original transform. Remove only this synthetic wrapper.
  if (root !== scene && root.parent !== scene) {
    throw new Error('优化结果的根层级发生变化，无法安全应用。')
  }
  for (const clip of animations) {
    for (const track of clip.tracks) {
      const separator = track.name.indexOf('.')
      const replacement = renamed.get(track.name.slice(0, separator))
      if (replacement !== undefined) track.name = replacement + track.name.slice(separator)
    }
  }
  root.removeFromParent()
  return root
}
