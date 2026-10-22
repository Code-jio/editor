import { toModelFormat } from '@/services/import/importCapabilities'
import type {
  ResourceAttempt,
  ResourceBundle,
} from '@/services/import/ResourceBundle'
import type { ResourceBundleRegistry } from '@/services/import/ResourceBundleRegistry'
import type {
  BatchAppendResult,
  EditorWarning,
  FileDescriptorDto,
  LoadPhase,
  LoadQueueItem,
  ModelId,
  ObjectUuid,
  OperationToken,
  QueueEvent,
  QueueItemId,
} from '@/types/editor'
import type { EditorError } from '@/types/errors'

const MAX_QUEUE_ITEM_ID_ATTEMPTS = 100

export interface ImportContext extends OperationToken {
  readonly signal?: AbortSignal
  reportPhase(phase: LoadPhase): void
  reportProgress(progress: number | null): void
}

export type LoadQueueExecutor = (
  item: LoadQueueItem,
  attempt: ResourceAttempt,
  context: ImportContext,
) => Promise<void>

export interface ModelLoadQueueOptions {
  readonly registry: ResourceBundleRegistry
  readonly executor: LoadQueueExecutor
  readonly queueItemIdFactory?: () => QueueItemId
  readonly initialWorkspaceGeneration?: number
}

export type QueueCleanupStage =
  | 'append-rollback'
  | 'remove'
  | 'cancel-pending'
  | 'workspace-reset'
  | 'dispose'
  | 'terminal-success'
  | 'terminal-cancel'
  | 'retain-retryable'

export interface QueueCleanupDiagnostic {
  readonly code: 'RESOURCE_RELEASE_FAILED'
  readonly stage: QueueCleanupStage
  readonly bundleId: LoadQueueItem['bundleId']
  readonly queueItemId: QueueItemId
  readonly resourcePath: string
  readonly technicalMessage: string
}

interface InternalQueueItem extends LoadQueueItem {
  referenceHeld: boolean
  cancelRequested: boolean
  activeOperationId: string | null
}

type QueueListener = (event: QueueEvent) => void

export class OperationCancelled extends Error {
  constructor(message = 'The operation was cancelled.') {
    super(message)
    this.name = 'OperationCancelled'
  }
}

function createQueueItemId(): QueueItemId {
  return `queue-${globalThis.crypto.randomUUID()}` as QueueItemId
}

function copyFileDescriptor(
  descriptor: FileDescriptorDto,
): FileDescriptorDto {
  return Object.freeze({
    resourceFileId: descriptor.resourceFileId,
    displayName: descriptor.displayName,
    virtualPath: descriptor.virtualPath,
    normalizedPath: descriptor.normalizedPath,
    extension: descriptor.extension,
    byteLength: descriptor.byteLength,
  })
}

function copyWarning(warning: EditorWarning): EditorWarning {
  return Object.freeze({ ...warning })
}

function copyError(error: EditorError): EditorError {
  return Object.freeze({
    ...error,
    scope: Object.freeze({ ...error.scope }),
  })
}

function copyQueueItem(item: LoadQueueItem): Readonly<LoadQueueItem> {
  const warnings = item.warnings.map(copyWarning)
  Object.freeze(warnings)

  return Object.freeze({
    queueItemId: item.queueItemId,
    batchId: item.batchId,
    bundleId: item.bundleId,
    mainFile: copyFileDescriptor(item.mainFile),
    format: item.format,
    stableOrder: item.stableOrder,
    attempt: item.attempt,
    status: item.status,
    phase: item.phase,
    progress: item.progress,
    warnings,
    error: item.error === null ? null : copyError(item.error),
  })
}

function captureErrorScope(
  value: unknown,
): EditorError['scope'] | null {
  if (value === null || typeof value !== 'object') {
    return null
  }

  try {
    const kind: unknown = Reflect.get(value, 'kind')

    if (kind === 'workspace') {
      return { kind }
    }
    if (kind === 'queue-item') {
      const queueItemId: unknown = Reflect.get(value, 'queueItemId')
      return typeof queueItemId === 'string'
        ? { kind, queueItemId: queueItemId as QueueItemId }
        : null
    }
    if (kind === 'model') {
      const modelId: unknown = Reflect.get(value, 'modelId')
      return typeof modelId === 'string'
        ? { kind, modelId: modelId as ModelId }
        : null
    }
    if (kind === 'object') {
      const modelId: unknown = Reflect.get(value, 'modelId')
      const uuid: unknown = Reflect.get(value, 'uuid')
      return typeof modelId === 'string' && typeof uuid === 'string'
        ? {
            kind,
            modelId: modelId as ModelId,
            uuid: uuid as ObjectUuid,
          }
        : null
    }
  } catch {
    return null
  }

  return null
}

function captureEditorError(value: unknown): EditorError | null {
  if (value === null || typeof value !== 'object') {
    return null
  }

  try {
    const code: unknown = Reflect.get(value, 'code')
    const severity: unknown = Reflect.get(value, 'severity')
    const scope = captureErrorScope(Reflect.get(value, 'scope'))
    const userMessage: unknown = Reflect.get(value, 'userMessage')
    const recoverable: unknown = Reflect.get(value, 'recoverable')
    const technicalMessage: unknown =
      Reflect.get(value, 'technicalMessage')
    const resourcePath: unknown = Reflect.get(value, 'resourcePath')

    if (
      typeof code !== 'string'
      || severity !== 'blocking'
      || scope === null
      || typeof userMessage !== 'string'
      || typeof recoverable !== 'boolean'
    ) {
      return null
    }

    return {
      code: code as EditorError['code'],
      severity,
      scope,
      userMessage,
      ...(typeof technicalMessage === 'string'
        ? { technicalMessage }
        : {}),
      ...(typeof resourcePath === 'string' ? { resourcePath } : {}),
      recoverable,
    }
  } catch {
    return null
  }
}

function isOperationCancelled(value: unknown): boolean {
  try {
    return value instanceof OperationCancelled
  } catch {
    return false
  }
}

function getTechnicalMessage(error: unknown): string {
  try {
    if (error instanceof Error) {
      const message: unknown = error.message
      return typeof message === 'string'
        ? message
        : 'Unknown cleanup error'
    }
  } catch {
    return 'Unknown cleanup error'
  }

  if (typeof error === 'string') {
    return error
  }

  try {
    return JSON.stringify(error) ?? String(error)
  } catch {
    try {
      return String(error)
    } catch {
      return 'Unknown cleanup error'
    }
  }
}

function toEditorError(
  error: unknown,
  item: LoadQueueItem,
): EditorError {
  const capturedError = captureEditorError(error)
  if (capturedError !== null) {
    return capturedError
  }

  return {
    code: 'MODEL_PARSE_FAILED',
    severity: 'blocking',
    scope: {
      kind: 'queue-item',
      queueItemId: item.queueItemId,
    },
    userMessage: 'The model could not be parsed.',
    technicalMessage: getTechnicalMessage(error),
    resourcePath: item.mainFile.virtualPath,
    recoverable: true,
  }
}

function isRemovable(item: LoadQueueItem): boolean {
  return (
    item.status === 'queued'
    || item.status === 'failed'
    || item.status === 'cancelled'
  )
}

export class ModelLoadQueue {
  readonly #registry: ResourceBundleRegistry
  readonly #executor: LoadQueueExecutor
  readonly #queueItemIdFactory: () => QueueItemId
  readonly #listeners = new Set<QueueListener>()
  readonly #issuedQueueItemIds = new Set<QueueItemId>()
  readonly #pendingReleases =
    new Map<QueueItemId, InternalQueueItem>()
  readonly #cleanupDiagnostics: QueueCleanupDiagnostic[] = []
  #items: InternalQueueItem[] = []
  #workspaceGeneration: number
  #nextStableOrder = 0
  #activeItem: InternalQueueItem | null = null
  #activeAbortController: AbortController | null = null
  #pumpPromise: Promise<void> | null = null
  #disposed = false

  constructor(options: ModelLoadQueueOptions) {
    this.#registry = options.registry
    this.#executor = options.executor
    this.#queueItemIdFactory =
      options.queueItemIdFactory ?? createQueueItemId
    this.#workspaceGeneration =
      options.initialWorkspaceGeneration ?? 0
  }

  appendBatch(bundle: ResourceBundle): BatchAppendResult {
    this.#assertUsable()

    const candidates: InternalQueueItem[] = []
    const unrecognizedFiles: string[] = []

    for (const descriptor of bundle.listMainFiles()) {
      const format = toModelFormat(descriptor.extension)
      if (format === undefined) {
        unrecognizedFiles.push(descriptor.virtualPath)
        continue
      }

      candidates.push({
        queueItemId: this.#issueQueueItemId(),
        batchId: bundle.batchId,
        bundleId: bundle.bundleId,
        mainFile: copyFileDescriptor(descriptor),
        format,
        stableOrder: this.#nextStableOrder++,
        attempt: 0,
        status: 'queued',
        phase: 'waiting',
        progress: null,
        warnings: [],
        error: null,
        referenceHeld: false,
        cancelRequested: false,
        activeOperationId: null,
      })
    }

    const possiblyRetained: InternalQueueItem[] = []
    try {
      for (const item of candidates) {
        item.referenceHeld = true
        possiblyRetained.push(item)
        const registeredBundle = this.#registry.retain(
          item.bundleId,
          item.queueItemId,
        )

        if (registeredBundle !== bundle) {
          throw new Error(
            `ResourceBundle identity mismatch: ${item.bundleId}`,
          )
        }
      }
    } catch (error) {
      const cleanupErrors: unknown[] = []

      for (const item of possiblyRetained) {
        const cleanupError = this.#releaseReference(
          item,
          'append-rollback',
        )
        if (cleanupError !== null) {
          cleanupErrors.push(cleanupError)
        }
      }

      if (cleanupErrors.length > 0) {
        throw new AggregateError(
          [error, ...cleanupErrors],
          'Appending the model batch failed and cleanup was incomplete.',
          { cause: error },
        )
      }

      throw error
    }

    this.#items.push(...candidates)
    this.#emit({
      type: 'batch-added',
      batchId: bundle.batchId,
    })
    this.#requestPump()

    return {
      batchId: bundle.batchId,
      queuedItemIds: candidates.map((item) => item.queueItemId),
      unrecognizedFiles,
      warnings: [],
    }
  }

  retry(queueItemId: QueueItemId, dependencies?: readonly File[]): void {
    if (this.#disposed) {
      return
    }

    const itemIndex = this.#items.findIndex(
      (item) => item.queueItemId === queueItemId,
    )
    const item = this.#items[itemIndex]

    if (item === undefined || item.status !== 'failed') {
      return
    }

    if (dependencies !== undefined) {
      if (
        dependencies.length === 0
        || item.error?.code !== 'MISSING_DEPENDENCY'
      ) {
        return
      }
      const bundle = this.#registry.get(item.bundleId)
      if (bundle === undefined) {
        throw new Error(`ResourceBundle is unavailable: ${item.bundleId}`)
      }
      bundle.addDependencies(item.mainFile, dependencies)
    }

    item.attempt += 1
    item.status = 'queued'
    item.phase = 'waiting'
    item.progress = null
    item.error = null
    item.cancelRequested = false
    item.activeOperationId = null
    item.stableOrder = this.#nextStableOrder++
    this.#items.splice(itemIndex, 1)
    this.#items.push(item)
    this.#emitItemUpdated(item)
    this.#requestPump()
  }

  remove(queueItemId: QueueItemId): void {
    if (this.#disposed) {
      return
    }

    const itemIndex = this.#items.findIndex(
      (item) => item.queueItemId === queueItemId,
    )
    const item = this.#items[itemIndex]

    if (item === undefined || !isRemovable(item)) {
      return
    }

    this.#items.splice(itemIndex, 1)
    this.#releaseReference(item, 'remove')
    this.#emitItemUpdated(item)
    this.#emitIdleIfAppropriate()
  }

  cancelPending(
    predicate: (item: LoadQueueItem) => boolean = () => true,
  ): void {
    if (this.#disposed) {
      return
    }

    for (const item of this.#items) {
      if (
        item.status !== 'queued'
        || !predicate(copyQueueItem(item) as LoadQueueItem)
      ) {
        continue
      }

      item.status = 'cancelled'
      item.phase = 'finished'
      item.progress = null
      item.error = null
      this.#releaseReference(item, 'cancel-pending')
      this.#emitItemUpdated(item)
    }

    this.#emitIdleIfAppropriate()
  }

  clearForWorkspaceReset(nextGeneration: number): void {
    if (this.#disposed) {
      return
    }

    this.#workspaceGeneration = nextGeneration
    this.#retryPendingReleases('workspace-reset')
    const activeItem = this.#activeItem

    if (activeItem !== null) {
      activeItem.cancelRequested = true
      activeItem.error = null
      this.#activeAbortController?.abort(new OperationCancelled())
    }

    for (const item of this.#items) {
      if (item === activeItem) {
        continue
      }

      if (item.status === 'queued') {
        item.status = 'cancelled'
        item.phase = 'finished'
        item.progress = null
        item.error = null
      }
      this.#releaseReference(item, 'workspace-reset')
    }

    this.#items = activeItem === null ? [] : [activeItem]

    if (activeItem === null && this.#pumpPromise === null) {
      this.#emit({ type: 'idle' })
    } else {
      if (activeItem !== null) {
        this.#emitItemUpdated(activeItem)
      }
    }
  }

  getSnapshot(): readonly Readonly<LoadQueueItem>[] {
    return Object.freeze(this.#items.map(copyQueueItem))
  }

  getDiagnostics(): readonly QueueCleanupDiagnostic[] {
    return Object.freeze(
      this.#cleanupDiagnostics.map((diagnostic) =>
        Object.freeze({ ...diagnostic }),
      ),
    )
  }

  subscribe(listener: QueueListener): () => void {
    if (this.#disposed) {
      return () => undefined
    }

    this.#listeners.add(listener)
    let subscribed = true

    return () => {
      if (!subscribed) {
        return
      }

      subscribed = false
      this.#listeners.delete(listener)
    }
  }

  dispose(): void {
    const wasDisposed = this.#disposed
    this.#disposed = true
    const pendingAttempted = this.#retryPendingReleases('dispose')

    if (wasDisposed) {
      return
    }

    this.#workspaceGeneration += 1
    const activeItem = this.#activeItem

    if (activeItem !== null) {
      activeItem.cancelRequested = true
      activeItem.error = null
      this.#activeAbortController?.abort(new OperationCancelled())
    }

    for (const item of this.#items) {
      if (
        item === activeItem
        || pendingAttempted.has(item.queueItemId)
      ) {
        continue
      }
      this.#releaseReference(item, 'dispose')
    }

    this.#items = activeItem === null ? [] : [activeItem]
    this.#listeners.clear()
  }

  #assertUsable(): void {
    if (this.#disposed) {
      throw new Error('ModelLoadQueue has been disposed')
    }
  }

  #issueQueueItemId(): QueueItemId {
    for (
      let attempt = 0;
      attempt < MAX_QUEUE_ITEM_ID_ATTEMPTS;
      attempt += 1
    ) {
      const queueItemId = this.#queueItemIdFactory()
      if (!this.#issuedQueueItemIds.has(queueItemId)) {
        this.#issuedQueueItemIds.add(queueItemId)
        return queueItemId
      }
    }

    throw new Error('Unable to issue a unique QueueItemId')
  }

  #requestPump(): void {
    if (
      this.#disposed
      || this.#pumpPromise !== null
      || !this.#items.some((item) => item.status === 'queued')
    ) {
      return
    }

    this.#pumpPromise = this.#runPump().finally(() => {
      this.#pumpPromise = null
      if (
        !this.#disposed
        && this.#items.some((item) => item.status === 'queued')
      ) {
        this.#requestPump()
      }
    })
  }

  async #runPump(): Promise<void> {
    while (!this.#disposed) {
      const item = this.#items.find(
        (candidate) => candidate.status === 'queued',
      )

      if (item === undefined) {
        this.#emit({ type: 'idle' })
        return
      }

      this.#activeItem = item
      const controller = new AbortController()
      this.#activeAbortController = controller
      item.status = 'loading'
      item.phase = 'reading'
      item.progress = null
      item.error = null
      item.cancelRequested = false
      item.activeOperationId = `${item.queueItemId}:${item.attempt}`
      this.#emitItemUpdated(item)

      await this.#execute(item, controller.signal)

      if (this.#activeAbortController === controller) {
        this.#activeAbortController = null
      }

      if (this.#activeItem === item) {
        this.#activeItem = null
      }
    }
  }

  async #execute(item: InternalQueueItem, signal: AbortSignal): Promise<void> {
    const operationId = item.activeOperationId
    const token: OperationToken = {
      workspaceGeneration: this.#workspaceGeneration,
      operationId:
        operationId ?? `${item.queueItemId}:${item.attempt}`,
    }
    let attempt: ResourceAttempt | null = null
    let failed = false
    let failure: unknown

    try {
      signal.throwIfAborted()
      const bundle = this.#registry.get(item.bundleId)
      if (bundle === undefined) {
        throw new Error(
          `ResourceBundle is unavailable: ${item.bundleId}`,
        )
      }

      attempt = bundle.createAttempt(item.mainFile)
      const context = this.#createImportContext(item, token, signal)
      await this.#executor(
        copyQueueItem(item) as LoadQueueItem,
        attempt,
        context,
      )
    } catch (error) {
      failed = true
      failure = error
    } finally {
      try {
        attempt?.dispose()
      } catch (error) {
        if (!failed) {
          failed = true
          failure = error
        }
      }
    }

    const isStale =
      this.#disposed
      || item.cancelRequested
      || token.workspaceGeneration !== this.#workspaceGeneration
      || item.activeOperationId !== token.operationId

    if (
      isStale
      || (failed && isOperationCancelled(failure))
    ) {
      item.status = 'cancelled'
      item.phase = 'finished'
      item.progress = null
      item.error = null
      item.activeOperationId = null
      this.#clearActiveIdentity(item)
      this.#releaseReference(item, 'terminal-cancel')
      this.#retryPendingReleases('terminal-cancel')
      this.#emitItemUpdated(item)
      return
    }

    if (failed) {
      item.status = 'failed'
      item.phase = 'finished'
      item.progress = null
      item.error = toEditorError(failure, item)
      item.activeOperationId = null
      this.#clearActiveIdentity(item)
      this.#retainRetryableReference(item)
      this.#emitItemUpdated(item)
      return
    }

    item.status = 'succeeded'
    item.phase = 'finished'
    item.progress = 1
    item.error = null
    item.activeOperationId = null
    this.#clearActiveIdentity(item)
    this.#releaseReference(item, 'terminal-success')
    this.#retryPendingReleases('terminal-success')
    this.#emitItemUpdated(item)
  }

  #createImportContext(
    item: InternalQueueItem,
    token: OperationToken,
    signal: AbortSignal,
  ): ImportContext {
    return Object.freeze({
      workspaceGeneration: token.workspaceGeneration,
      operationId: token.operationId,
      signal,
      reportPhase: (phase: LoadPhase) => {
        if (!this.#canAcceptReport(item, token) || item.phase === phase) {
          return
        }

        item.phase = phase
        item.progress = null
        this.#emitItemUpdated(item)
      },
      reportProgress: (progress: number | null) => {
        if (!this.#canAcceptReport(item, token)) {
          return
        }

        item.progress = progress !== null && Number.isFinite(progress)
          ? Math.max(0, Math.min(1, progress))
          : null
        this.#emitItemUpdated(item)
      },
    })
  }

  #canAcceptReport(
    item: InternalQueueItem,
    token: OperationToken,
  ): boolean {
    return (
      !this.#disposed
      && !item.cancelRequested
      && this.#activeItem === item
      && item.status === 'loading'
      && item.activeOperationId === token.operationId
      && token.workspaceGeneration === this.#workspaceGeneration
    )
  }

  #clearActiveIdentity(item: InternalQueueItem): void {
    if (this.#activeItem === item) {
      this.#activeItem = null
    }
  }

  #retainRetryableReference(item: InternalQueueItem): void {
    if (!item.referenceHeld) {
      return
    }

    try {
      this.#registry.releaseReference(
        item.bundleId,
        item.queueItemId,
        { retryable: true },
      )
    } catch (error) {
      this.#recordCleanupFailure(
        item,
        'retain-retryable',
        error,
      )
    }
  }

  #releaseReference(
    item: InternalQueueItem,
    stage: QueueCleanupStage,
  ): unknown | null {
    if (!item.referenceHeld) {
      this.#pendingReleases.delete(item.queueItemId)
      return null
    }

    try {
      this.#registry.releaseReference(
        item.bundleId,
        item.queueItemId,
      )
      item.referenceHeld = false
      this.#pendingReleases.delete(item.queueItemId)
      return null
    } catch (error) {
      this.#pendingReleases.set(item.queueItemId, item)
      this.#recordCleanupFailure(item, stage, error)
      return error
    }
  }

  #retryPendingReleases(
    stage: QueueCleanupStage,
  ): ReadonlySet<QueueItemId> {
    const attempted = new Set<QueueItemId>()

    for (const item of [...this.#pendingReleases.values()]) {
      attempted.add(item.queueItemId)
      this.#releaseReference(item, stage)
    }

    return attempted
  }

  #recordCleanupFailure(
    item: InternalQueueItem,
    stage: QueueCleanupStage,
    error: unknown,
  ): void {
    const technicalMessage = getTechnicalMessage(error)
    const diagnostic: QueueCleanupDiagnostic = Object.freeze({
      code: 'RESOURCE_RELEASE_FAILED',
      stage,
      bundleId: item.bundleId,
      queueItemId: item.queueItemId,
      resourcePath: item.mainFile.virtualPath,
      technicalMessage,
    })
    this.#cleanupDiagnostics.push(diagnostic)

    const warningMessage =
      `Local resources could not be released during ${stage}: `
      + technicalMessage
    const alreadyReported = item.warnings.some(
      (warning) =>
        warning.code === diagnostic.code
        && warning.message === warningMessage,
    )

    if (!alreadyReported) {
      item.warnings.push({
        code: diagnostic.code,
        message: warningMessage,
        queueItemId: item.queueItemId,
        resourcePath: item.mainFile.virtualPath,
      })
    }
  }

  #emitItemUpdated(item: LoadQueueItem): void {
    this.#emit({
      type: 'item-updated',
      queueItemId: item.queueItemId,
    })
  }

  #emitIdleIfAppropriate(): void {
    if (
      this.#activeItem === null
      && this.#pumpPromise === null
      && !this.#items.some((item) => item.status === 'queued')
    ) {
      this.#emit({ type: 'idle' })
    }
  }

  #emit(event: QueueEvent): void {
    const snapshot = Object.freeze({ ...event }) as QueueEvent

    for (const listener of [...this.#listeners]) {
      try {
        listener(snapshot)
      } catch {
        // A presentation listener cannot interrupt queue ownership cleanup.
      }
    }
  }
}
