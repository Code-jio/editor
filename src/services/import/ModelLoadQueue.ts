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
  ModelSource,
  OperationToken,
  QueueEvent,
  QueueItemId,
} from '@/types/editor'
import type { EditorError } from '@/types/errors'

const MAX_QUEUE_ITEM_ID_ATTEMPTS = 100

export interface ImportContext extends OperationToken {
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

function toModelFormat(
  extension: string,
): ModelSource['format'] | undefined {
  const normalizedExtension = extension.toLowerCase()

  switch (normalizedExtension) {
    case 'glb':
    case 'gltf':
    case 'fbx':
    case 'obj':
      return normalizedExtension
    default:
      return undefined
  }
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

function isEditorError(value: unknown): value is EditorError {
  if (value === null || typeof value !== 'object') {
    return false
  }

  const candidate = value as Partial<EditorError>
  return (
    typeof candidate.code === 'string'
    && candidate.severity === 'blocking'
    && candidate.scope !== undefined
    && typeof candidate.scope === 'object'
    && typeof candidate.userMessage === 'string'
    && typeof candidate.recoverable === 'boolean'
  )
}

function getTechnicalMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }

  if (typeof error === 'string') {
    return error
  }

  try {
    return JSON.stringify(error) ?? String(error)
  } catch {
    return String(error)
  }
}

function toEditorError(
  error: unknown,
  item: LoadQueueItem,
): EditorError {
  if (isEditorError(error)) {
    return {
      ...error,
      scope: { ...error.scope },
    }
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
  #items: InternalQueueItem[] = []
  #workspaceGeneration: number
  #nextStableOrder = 0
  #activeItem: InternalQueueItem | null = null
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

    const retained: InternalQueueItem[] = []
    try {
      for (const item of candidates) {
        const registeredBundle = this.#registry.retain(
          item.bundleId,
          item.queueItemId,
        )
        item.referenceHeld = true
        retained.push(item)

        if (registeredBundle !== bundle) {
          throw new Error(
            `ResourceBundle identity mismatch: ${item.bundleId}`,
          )
        }
      }
    } catch (error) {
      for (const item of retained) {
        this.#releaseReference(item)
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

  retry(queueItemId: QueueItemId): void {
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

    item.attempt += 1
    item.status = 'queued'
    item.phase = 'waiting'
    item.progress = null
    item.error = null
    item.cancelRequested = false
    item.activeOperationId = null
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
    this.#releaseReference(item)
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
      this.#releaseReference(item)
      this.#emitItemUpdated(item)
    }

    this.#emitIdleIfAppropriate()
  }

  clearForWorkspaceReset(nextGeneration: number): void {
    if (this.#disposed) {
      return
    }

    this.#workspaceGeneration = nextGeneration
    const activeItem = this.#activeItem

    if (activeItem !== null) {
      activeItem.cancelRequested = true
      activeItem.error = null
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
      this.#releaseReference(item)
    }

    this.#items = activeItem === null ? [] : [activeItem]

    if (activeItem === null) {
      this.#emit({ type: 'idle' })
    } else {
      this.#emitItemUpdated(activeItem)
    }
  }

  getSnapshot(): readonly Readonly<LoadQueueItem>[] {
    return Object.freeze(this.#items.map(copyQueueItem))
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
    if (this.#disposed) {
      return
    }

    this.#disposed = true
    this.#workspaceGeneration += 1
    const activeItem = this.#activeItem

    if (activeItem !== null) {
      activeItem.cancelRequested = true
      activeItem.error = null
    }

    for (const item of this.#items) {
      if (item === activeItem) {
        continue
      }
      this.#releaseReference(item)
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
      item.status = 'loading'
      item.phase = 'reading'
      item.progress = null
      item.error = null
      item.cancelRequested = false
      item.activeOperationId = `${item.queueItemId}:${item.attempt}`
      this.#emitItemUpdated(item)

      await this.#execute(item)

      if (this.#activeItem === item) {
        this.#activeItem = null
      }
    }
  }

  async #execute(item: InternalQueueItem): Promise<void> {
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
      const bundle = this.#registry.get(item.bundleId)
      if (bundle === undefined) {
        throw new Error(
          `ResourceBundle is unavailable: ${item.bundleId}`,
        )
      }

      attempt = bundle.createAttempt(item.mainFile)
      const context = this.#createImportContext(item, token)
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
      || (failed && failure instanceof OperationCancelled)
    ) {
      item.status = 'cancelled'
      item.phase = 'finished'
      item.progress = null
      item.error = null
      item.activeOperationId = null
      this.#releaseReference(item)
      this.#emitItemUpdated(item)
      return
    }

    if (failed) {
      item.status = 'failed'
      item.phase = 'finished'
      item.progress = null
      item.error = toEditorError(failure, item)
      item.activeOperationId = null
      this.#retainRetryableReference(item)
      this.#emitItemUpdated(item)
      return
    }

    item.status = 'succeeded'
    item.phase = 'finished'
    item.progress = 1
    item.error = null
    item.activeOperationId = null
    this.#releaseReference(item)
    this.#emitItemUpdated(item)
  }

  #createImportContext(
    item: InternalQueueItem,
    token: OperationToken,
  ): ImportContext {
    return Object.freeze({
      workspaceGeneration: token.workspaceGeneration,
      operationId: token.operationId,
      reportPhase: (phase: LoadPhase) => {
        if (!this.#canAcceptReport(item, token)) {
          return
        }

        item.phase = phase
        this.#emitItemUpdated(item)
      },
      reportProgress: (progress: number | null) => {
        if (!this.#canAcceptReport(item, token)) {
          return
        }

        item.progress = progress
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

  #retainRetryableReference(item: InternalQueueItem): void {
    if (!item.referenceHeld) {
      return
    }

    this.#registry.releaseReference(
      item.bundleId,
      item.queueItemId,
      { retryable: true },
    )
  }

  #releaseReference(item: InternalQueueItem): void {
    if (!item.referenceHeld) {
      return
    }

    item.referenceHeld = false
    this.#registry.releaseReference(
      item.bundleId,
      item.queueItemId,
    )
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
