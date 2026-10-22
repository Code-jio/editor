import * as THREE from 'three'
import type { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'

import { runCleanupActions } from '@/editor/cleanup'
import { disposeCollectedModelResources } from '@/editor/ResourceRegistry'
import { CadImportAdapter } from '@/services/import/adapters/CadImportAdapter'
import { FbxImportAdapter } from '@/services/import/adapters/FbxImportAdapter'
import { GeometryImportAdapter } from '@/services/import/adapters/GeometryImportAdapter'
import { GltfImportAdapter } from '@/services/import/adapters/GltfImportAdapter'
import { IfcImportAdapter } from '@/services/import/adapters/IfcImportAdapter'
import {
  resolveAdapterUrl,
  type ModelImportAdapter,
} from '@/services/import/adapters/ModelImportAdapter'
import { ObjImportAdapter } from '@/services/import/adapters/ObjImportAdapter'
import { PointCloudImportAdapter } from '@/services/import/adapters/PointCloudImportAdapter'
import { LasImportAdapter } from '@/services/import/adapters/LasImportAdapter'
import { applyMetadataSidecar } from '@/services/import/metadataSidecar'
import { normalizeModelUnits } from '@/services/import/modelUnits'
import { OperationCancelled } from '@/services/import/ModelLoadQueue'
import type { ResolveImportUnit } from '@/types/modelUnits'
import type { OptimizationIdentity } from '@/services/optimization/optimizationIdentity'
import {
  toModelImportError,
  unsupportedFormatError,
} from '@/services/import/importErrors'
import {
  ResourceResolutionError,
  type ResourceAttempt,
} from '@/services/import/ResourceBundle'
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
  readonly signal?: AbortSignal
  readonly optimizationIdentity?: OptimizationIdentity
  workspaceGeneration: number
  operationId: string
  reportPhase(phase: LoadPhase): void
  reportProgress(progress: number | null): void
}

export interface ModelImportServiceOptions {
  readonly resolveImportUnit?: ResolveImportUnit
  readonly configureKtx2Loader?: (loader: KTX2Loader) => void
  readonly adapters?: readonly ModelImportAdapter[]
  readonly loadingManagerFactory?: () => THREE.LoadingManager
  readonly loadingActivity?: LoadingActivityOptions
}

export interface LoadingActivityScheduler {
  now(): number
  schedule(callback: () => void, delayMs: number): () => void
}

export interface LoadingActivityOptions {
  readonly scheduler?: LoadingActivityScheduler
  readonly quietTurns?: number
  readonly timeoutMs?: number
}

interface LoadingActivity {
  waitForIdle(): Promise<void>
}

interface ResolvedLoadingActivityOptions {
  readonly scheduler: LoadingActivityScheduler
  readonly quietTurns: number
  readonly timeoutMs: number
}

const DEFAULT_LOADING_ACTIVITY_SCHEDULER: LoadingActivityScheduler = {
  now: () => performance.now(),
  schedule(callback, delayMs) {
    const handle = setTimeout(callback, delayMs)
    return () => clearTimeout(handle)
  },
}
const DEFAULT_LOADING_ACTIVITY_QUIET_TURNS = 2
const DEFAULT_LOADING_ACTIVITY_TIMEOUT_MS = 30_000

function positiveFiniteNumber(
  value: number | undefined,
  fallback: number,
): number {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0
    ? value
    : fallback
}

function resolveLoadingActivityOptions(
  options: LoadingActivityOptions | undefined,
): ResolvedLoadingActivityOptions {
  return {
    scheduler:
      options?.scheduler ?? DEFAULT_LOADING_ACTIVITY_SCHEDULER,
    quietTurns: Math.ceil(
      positiveFiniteNumber(
        options?.quietTurns,
        DEFAULT_LOADING_ACTIVITY_QUIET_TURNS,
      ),
    ),
    timeoutMs: positiveFiniteNumber(
      options?.timeoutMs,
      DEFAULT_LOADING_ACTIVITY_TIMEOUT_MS,
    ),
  }
}

function trackLoadingActivity(
  manager: THREE.LoadingManager,
  options: ResolvedLoadingActivityOptions,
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
  let activityRevision = 0

  const loadingFailure = (): Error | undefined =>
    failedUrls.length === 0
      ? undefined
      : new Error(
          `Failed to load model dependencies: ${failedUrls.join(', ')}`,
        )

  const timeoutFailure = (): Error =>
    new Error(
      `Model dependency loading timed out after ${options.timeoutMs} ms.`,
    )

  const settle = (): void => {
    if (activeItems !== 0) {
      return
    }
    const failure = loadingFailure()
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
    activityRevision += 1
  }
  manager.itemEnd = (url) => {
    try {
      itemEnd(url)
    } finally {
      activeItems = Math.max(0, activeItems - 1)
      activityRevision += 1
      settle()
    }
  }
  manager.itemError = (url) => {
    failedUrls.push(url)
    activityRevision += 1
    itemError(url)
  }

  const waitForScheduledTurn = (deadline: number): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      const remaining = deadline - options.scheduler.now()
      if (remaining <= 0) {
        reject(timeoutFailure())
        return
      }

      let settled = false
      let cancelTurn = (): void => undefined
      let cancelTimeout = (): void => undefined
      const finish = (operation: () => void): void => {
        if (settled) {
          return
        }
        settled = true
        cancelTurn()
        cancelTimeout()
        operation()
      }

      try {
        cancelTurn = options.scheduler.schedule(
          () => finish(resolve),
          0,
        )
        if (!settled) {
          cancelTimeout = options.scheduler.schedule(
            () => finish(() => reject(timeoutFailure())),
            remaining,
          )
        }
      } catch (error: unknown) {
        finish(() => reject(error))
      }
    })

  const waitForActiveItems = (deadline: number): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (activeItems === 0) {
        const failure = loadingFailure()
        if (failure === undefined) {
          resolve()
        } else {
          reject(failure)
        }
        return
      }

      const remaining = deadline - options.scheduler.now()
      if (remaining <= 0) {
        reject(timeoutFailure())
        return
      }

      let settled = false
      let cancelTimeout = (): void => undefined
      const waiter = {
        resolve: () => finish(resolve),
        reject: (error: Error) => finish(() => reject(error)),
      }
      const finish = (operation: () => void): void => {
        if (settled) {
          return
        }
        settled = true
        waiters.delete(waiter)
        cancelTimeout()
        operation()
      }

      waiters.add(waiter)
      try {
        cancelTimeout = options.scheduler.schedule(
          () => finish(() => reject(timeoutFailure())),
          remaining,
        )
      } catch (error: unknown) {
        finish(() => reject(error))
      }
    })

  return {
    async waitForIdle(): Promise<void> {
      const deadline =
        options.scheduler.now() + options.timeoutMs
      let quietTurns = 0
      let observedRevision = activityRevision

      while (quietTurns < options.quietTurns) {
        await waitForScheduledTurn(deadline)
        if (activeItems > 0) {
          await waitForActiveItems(deadline)
          quietTurns = 0
          observedRevision = activityRevision
          continue
        }

        const failure = loadingFailure()
        if (failure !== undefined) {
          throw failure
        }
        if (activityRevision === observedRevision) {
          quietTurns += 1
        } else {
          quietTurns = 0
          observedRevision = activityRevision
        }
      }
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
  readonly #resolveImportUnit: ResolveImportUnit | undefined
  readonly #adapters: readonly ModelImportAdapter[]
  readonly #loadingManagerFactory: () => THREE.LoadingManager
  readonly #loadingActivity: ResolvedLoadingActivityOptions

  constructor(options: ModelImportServiceOptions = {}) {
    this.#resolveImportUnit = options.resolveImportUnit
    this.#adapters = options.adapters ?? [
      new GltfImportAdapter({ configureKtx2Loader: options.configureKtx2Loader }),
      new FbxImportAdapter(),
      new ObjImportAdapter(),
      new GeometryImportAdapter(),
      new PointCloudImportAdapter(),
      new LasImportAdapter(),
      new CadImportAdapter(),
      new IfcImportAdapter(),
    ]
    this.#loadingManagerFactory =
      options.loadingManagerFactory ?? (() => new THREE.LoadingManager())
    this.#loadingActivity = resolveLoadingActivityOptions(
      options.loadingActivity,
    )
  }

  async import(
    item: LoadQueueItem,
    attempt: ResourceAttempt,
    context: ImportContext,
  ): Promise<ImportedModel> {
    context.signal?.throwIfAborted()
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
    const activity = trackLoadingActivity(
      manager,
      this.#loadingActivity,
    )
    const resolutionErrors: ResourceResolutionError[] = []
    manager.setURLModifier((url) => {
      try {
        return resolveAdapterUrl(manager, attempt, url)
      } catch (error) {
        // Some loaders recover from a missing texture by returning a model
        // without it. Keep the actionable path so the queue can be repaired.
        if (error instanceof ResourceResolutionError) {
          resolutionErrors.push(error)
        }
        throw error
      }
    })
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
    const adapterCleanup: (() => void)[] = []
    try {
      parsed = await adapter.parse({
        item, attempt, manager,
        signal: context.signal,
        optimizationIdentity: context.optimizationIdentity,
        registerCleanup: (cleanup) => adapterCleanup.push(cleanup),
        reportProgress: context.reportProgress,
      })
    } catch (error: unknown) {
      parseError = error
    }

    const blockingResolutionError = () => resolutionErrors.find((error) =>
      !parsed?.warnings.some((warning) =>
        error.code === 'MISSING_DEPENDENCY'
        && warning.code === 'MISSING_MATERIAL_LIBRARY'
        && warning.resourcePath === error.resourcePath,
      ),
    )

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
      let loadingError: unknown
      try {
        await activity.waitForIdle()
      } catch (error) {
        loadingError = error
      }
      const primaryError = parseError ?? blockingResolutionError() ?? loadingError
      // Texture jobs may outlive parse rejection. Dispose decoder workers only
      // after loading has settled (or timed out), including failed imports.
      try {
        runCleanupActions(adapterCleanup, 'Import plugin cleanup failed.')
      } catch (cleanupError) {
        throw primaryError === undefined ? cleanupError : new AggregateError(
          [primaryError, cleanupError], 'Import and plugin cleanup both failed.',
          { cause: primaryError },
        )
      }
      context.signal?.throwIfAborted()
      if (loadingError !== undefined) {
        throw primaryError
      }
      if (parseError !== undefined) {
        throw parseError
      }
      const unresolvedDependency = blockingResolutionError()
      if (unresolvedDependency !== undefined) {
        throw unresolvedDependency
      }
      if (parsed?.root?.isObject3D !== true) {
        throw new TypeError('The import adapter returned no Object3D root.')
      }
      if (parsed === undefined) {
        throw new TypeError('The import adapter returned no result.')
      }

      const sourceRoot = parsed.root
      const resolveUnit = this.#resolveImportUnit
      const normalized = await normalizeModelUnits(
        parsed.root, item.format, item.mainFile.displayName,
        resolveUnit === undefined ? undefined : async (request, signal) => {
          context.reportPhase('waiting')
          const unit = await resolveUnit(request, signal)
          context.reportPhase('parsing')
          return unit
        }, context.signal, item.batchId,
      )
      parsed.root = normalized.root
      if (normalized.animations !== undefined) parsed.animations = normalized.animations
      context.signal?.throwIfAborted()
      // Business metadata must not masquerade as a decoder's declared units.
      // Apply it to the original object, preserving its semantic ownership.
      await applyMetadataSidecar(sourceRoot, attempt, context.signal)

      resources = createCollectedModelResources()
      const analysis = analyzeModel(
        parsed.root,
        parsed.animations,
        resources,
      )
      return {
        root: parsed.root,
        animations: [...parsed.animations],
        source: { ...modelSource(item), units: normalized.units, gltfExtensions: parsed.gltfExtensions },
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
      const importError = error instanceof OperationCancelled ? error : toModelImportError(item, error)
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
