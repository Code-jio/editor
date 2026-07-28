import * as THREE from 'three'

import { disposeCollectedModelResources } from '@/editor/ResourceRegistry'
import { FbxImportAdapter } from '@/services/import/adapters/FbxImportAdapter'
import { GltfImportAdapter } from '@/services/import/adapters/GltfImportAdapter'
import {
  resolveAdapterUrl,
  type ModelImportAdapter,
} from '@/services/import/adapters/ModelImportAdapter'
import { ObjImportAdapter } from '@/services/import/adapters/ObjImportAdapter'
import {
  toModelImportError,
  unsupportedFormatError,
} from '@/services/import/importErrors'
import type { ResourceAttempt } from '@/services/import/ResourceBundle'
import type {
  ImportedModel,
  LoadPhase,
  LoadQueueItem,
  ModelSource,
} from '@/types/editor'
import {
  analyzeModel,
  collectModelResources,
  createCollectedModelResources,
} from '@/utils/modelStatistics'

export interface ImportContext {
  workspaceGeneration: number
  operationId: string
  reportPhase(phase: LoadPhase): void
  reportProgress(progress: number | null): void
}

export interface ModelImportServiceOptions {
  readonly adapters?: readonly ModelImportAdapter[]
  readonly loadingManagerFactory?: () => THREE.LoadingManager
}

interface LoadingActivity {
  waitForIdle(): Promise<void>
}

function trackLoadingActivity(
  manager: THREE.LoadingManager,
): LoadingActivity {
  const itemStart = manager.itemStart.bind(manager)
  const itemEnd = manager.itemEnd.bind(manager)
  const itemError = manager.itemError.bind(manager)
  const waiters = new Set<{
    resolve(): void
    reject(error: Error): void
  }>()
  const failedUrls: string[] = []
  let activeItems = 0

  const settle = (): void => {
    if (activeItems !== 0) {
      return
    }
    const failure =
      failedUrls.length === 0
        ? undefined
        : new Error(
            `Failed to load model dependencies: ${failedUrls.join(', ')}`,
          )
    for (const waiter of waiters) {
      if (failure === undefined) {
        waiter.resolve()
      } else {
        waiter.reject(failure)
      }
    }
    waiters.clear()
  }

  manager.itemStart = (url) => {
    itemStart(url)
    activeItems += 1
  }
  manager.itemEnd = (url) => {
    try {
      itemEnd(url)
    } finally {
      activeItems = Math.max(0, activeItems - 1)
      settle()
    }
  }
  manager.itemError = (url) => {
    failedUrls.push(url)
    itemError(url)
  }

  return {
    async waitForIdle(): Promise<void> {
      await Promise.resolve()
      if (activeItems === 0) {
        settle()
        if (failedUrls.length > 0) {
          throw new Error(
            `Failed to load model dependencies: ${failedUrls.join(', ')}`,
          )
        }
        return
      }
      await new Promise<void>((resolve, reject) => {
        waiters.add({ resolve, reject })
      })
    },
  }
}

function modelSource(item: LoadQueueItem): ModelSource {
  return {
    batchId: item.batchId,
    fileName: item.mainFile.displayName,
    virtualPath: item.mainFile.virtualPath,
    format: item.format,
    byteLength: item.mainFile.byteLength,
  }
}

export class ModelImportService {
  readonly #adapters: readonly ModelImportAdapter[]
  readonly #loadingManagerFactory: () => THREE.LoadingManager

  constructor(options: ModelImportServiceOptions = {}) {
    this.#adapters = options.adapters ?? [
      new GltfImportAdapter(),
      new FbxImportAdapter(),
      new ObjImportAdapter(),
    ]
    this.#loadingManagerFactory =
      options.loadingManagerFactory ?? (() => new THREE.LoadingManager())
  }

  async import(
    item: LoadQueueItem,
    attempt: ResourceAttempt,
    context: ImportContext,
  ): Promise<ImportedModel> {
    if (item.mainFile.extension.toLowerCase() !== item.format) {
      throw unsupportedFormatError(item)
    }
    const adapter = this.#adapters.find((candidate) =>
      candidate.formats.includes(item.format),
    )
    if (adapter === undefined) {
      throw unsupportedFormatError(item)
    }

    const manager = this.#loadingManagerFactory()
    const activity = trackLoadingActivity(manager)
    manager.setURLModifier((url) =>
      resolveAdapterUrl(manager, attempt, url),
    )
    context.reportProgress(null)
    context.reportPhase('reading')
    context.reportPhase('resolving-dependencies')
    context.reportPhase('parsing')

    let parsed:
      | Awaited<ReturnType<ModelImportAdapter['parse']>>
      | undefined
    let resources:
      | ReturnType<typeof createCollectedModelResources>
      | undefined
    let parseError: unknown
    try {
      parsed = await adapter.parse({ item, attempt, manager })
    } catch (error: unknown) {
      parseError = error
    }

    const collectParsedRootResources = (): void => {
      if (parsed === undefined) {
        return
      }
      const root = parsed.root
      if (root === null || typeof root !== 'object') {
        return
      }
      resources ??= createCollectedModelResources()
      collectModelResources(root, resources)
    }

    try {
      await activity.waitForIdle()
      if (parseError !== undefined) {
        throw parseError
      }
      if (parsed?.root?.isObject3D !== true) {
        throw new TypeError('The import adapter returned no Object3D root.')
      }
      if (parsed === undefined) {
        throw new TypeError('The import adapter returned no result.')
      }

      resources = createCollectedModelResources()
      const analysis = analyzeModel(
        parsed.root,
        parsed.animations,
        resources,
      )
      return {
        root: parsed.root,
        animations: [...parsed.animations],
        source: modelSource(item),
        statistics: analysis.statistics,
        warnings: [
          ...parsed.warnings,
          ...attempt.listResolutionWarnings(),
          ...analysis.warnings,
        ],
        resources,
      }
    } catch (error: unknown) {
      const cleanupErrors: unknown[] = []
      try {
        collectParsedRootResources()
      } catch (collectionError: unknown) {
        cleanupErrors.push(collectionError)
      }
      if (resources !== undefined) {
        try {
          disposeCollectedModelResources(resources)
        } catch (cleanupError: unknown) {
          cleanupErrors.push(cleanupError)
        }
      }
      const importError = toModelImportError(item, error)
      if (cleanupErrors.length > 0) {
        throw new AggregateError(
          [importError, ...cleanupErrors],
          'Model import post-processing and cleanup both failed.',
          { cause: error },
        )
      }
      throw importError
    }
  }
}
