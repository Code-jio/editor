import type * as THREE from 'three'

import type { ResourceAttempt } from '@/services/import/ResourceBundle'
import type {
  EditorWarning,
  LoadQueueItem,
  ModelSource,
} from '@/types/editor'

export interface AdapterInput {
  item: LoadQueueItem
  attempt: ResourceAttempt
  manager: THREE.LoadingManager
}

export interface AdapterResult {
  root: THREE.Object3D
  animations: THREE.AnimationClip[]
  warnings: EditorWarning[]
}

export interface ModelImportAdapter {
  readonly formats: readonly ModelSource['format'][]
  parse(input: AdapterInput): Promise<AdapterResult>
}

const loaderOwnedObjectUrls = new WeakMap<
  THREE.LoadingManager,
  Set<string>
>()

export function registerLoaderOwnedObjectUrl(
  manager: THREE.LoadingManager,
  url: string,
): void {
  let urls = loaderOwnedObjectUrls.get(manager)
  if (urls === undefined) {
    urls = new Set()
    loaderOwnedObjectUrls.set(manager, urls)
  }
  urls.add(url)
}

export function clearLoaderOwnedObjectUrls(
  manager: THREE.LoadingManager,
): void {
  loaderOwnedObjectUrls.delete(manager)
}

export function resolveAdapterUrl(
  manager: THREE.LoadingManager,
  attempt: ResourceAttempt,
  url: string,
): string {
  if (loaderOwnedObjectUrls.get(manager)?.has(url) === true) {
    return url
  }
  return attempt.resolve(url)
}
