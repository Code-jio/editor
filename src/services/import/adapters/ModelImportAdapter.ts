import type * as THREE from 'three'
import type { OptimizationIdentity } from '@/services/optimization/optimizationIdentity'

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
  signal?: AbortSignal
  optimizationIdentity?: OptimizationIdentity
  registerCleanup?: (cleanup: () => void) => void
  reportProgress?: (progress: number | null) => void
}

export interface AdapterResult {
  root: THREE.Object3D
  animations: THREE.AnimationClip[]
  warnings: EditorWarning[]
  gltfExtensions?: readonly string[]
}

export interface ModelImportAdapter {
  readonly formats: readonly ModelSource['format'][]
  parse(input: AdapterInput): Promise<AdapterResult>
}

interface LoaderObjectUrlProvenanceState {
  readonly declaredUris: ReadonlySet<string>
  readonly observedUrls: Set<string>
  readonly consumedInternalUrls: Set<string>
  readonly revokedInternalUrls: Set<string>
}

export interface LoaderObjectUrlProvenance {
  observeCreated(url: string): void
  observeRevoked(url: string): void
  listUnrevokedConsumedUrls(): readonly string[]
  dispose(): void
}

const loaderObjectUrlProvenance = new WeakMap<
  THREE.LoadingManager,
  LoaderObjectUrlProvenanceState
>()

export function beginLoaderObjectUrlProvenance(
  manager: THREE.LoadingManager,
  declaredUris: ReadonlySet<string>,
): LoaderObjectUrlProvenance {
  if (loaderObjectUrlProvenance.has(manager)) {
    throw new Error(
      'Object URL provenance is already active for this LoadingManager.',
    )
  }

  const state: LoaderObjectUrlProvenanceState = {
    declaredUris,
    observedUrls: new Set(),
    consumedInternalUrls: new Set(),
    revokedInternalUrls: new Set(),
  }
  loaderObjectUrlProvenance.set(manager, state)
  let disposed = false

  return {
    observeCreated(url) {
      if (!disposed) {
        state.observedUrls.add(url)
      }
    },
    observeRevoked(url) {
      if (!disposed && state.consumedInternalUrls.has(url)) {
        state.revokedInternalUrls.add(url)
      }
    },
    listUnrevokedConsumedUrls() {
      if (disposed) {
        return []
      }
      return [...state.consumedInternalUrls].filter(
        (url) => !state.revokedInternalUrls.has(url),
      )
    },
    dispose() {
      if (disposed) {
        return
      }
      disposed = true
      loaderObjectUrlProvenance.delete(manager)
      state.observedUrls.clear()
      state.consumedInternalUrls.clear()
      state.revokedInternalUrls.clear()
    },
  }
}

export function resolveAdapterUrl(
  manager: THREE.LoadingManager,
  attempt: ResourceAttempt,
  url: string,
): string {
  const provenance = loaderObjectUrlProvenance.get(manager)
  if (provenance !== undefined) {
    if (provenance.declaredUris.has(url)) {
      return attempt.resolve(url)
    }
    if (provenance.observedUrls.has(url)) {
      provenance.consumedInternalUrls.add(url)
      return url
    }
  }
  return attempt.resolve(url)
}
