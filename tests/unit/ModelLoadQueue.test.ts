import { describe, expect, it, vi } from 'vitest'

import {
  ModelLoadQueue,
  OperationCancelled,
  type ImportContext,
  type LoadQueueExecutor,
} from '@/services/import/ModelLoadQueue'
import type {
  ResourceAttempt,
  ResourceBundle,
} from '@/services/import/ResourceBundle'
import { ResourceBundleRegistry } from '@/services/import/ResourceBundleRegistry'
import type {
  BatchId,
  LoadQueueItem,
  QueueEvent,
  QueueItemId,
  ResourceBundleId,
} from '@/types/editor'

interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T | PromiseLike<T>): void
  reject(reason?: unknown): void
}

interface ControlledExecution {
  readonly item: Readonly<LoadQueueItem>
  readonly attempt: ResourceAttempt
  readonly context: ImportContext
  readonly gate: Deferred<void>
  readonly finished: Promise<void>
}

function deferred<T>(): Deferred<T> {
  let resolvePromise!: (value: T | PromiseLike<T>) => void
  let rejectPromise!: (reason?: unknown) => void
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve
    rejectPromise = reject
  })

  return {
    promise,
    resolve: resolvePromise,
    reject: rejectPromise,
  }
}

function createControlledExecutor(): {
  readonly executor: LoadQueueExecutor
  readonly calls: ControlledExecution[]
  waitForCall(index: number): Promise<ControlledExecution>
  getMaximumConcurrency(): number
} {
  const calls: ControlledExecution[] = []
  const waiters = new Map<number, Deferred<ControlledExecution>>()
  let activeCount = 0
  let maximumConcurrency = 0

  const executor: LoadQueueExecutor = async (
    item,
    attempt,
    context,
  ) => {
    const gate = deferred<void>()
    const finished = deferred<void>()
    const call: ControlledExecution = {
      item,
      attempt,
      context,
      gate,
      finished: finished.promise,
    }

    activeCount += 1
    maximumConcurrency = Math.max(maximumConcurrency, activeCount)
    calls.push(call)
    waiters.get(calls.length - 1)?.resolve(call)

    try {
      await gate.promise
    } finally {
      activeCount -= 1
      finished.resolve()
    }
  }

  return {
    executor,
    calls,
    waitForCall(index) {
      const existing = calls[index]
      if (existing !== undefined) {
        return Promise.resolve(existing)
      }

      const waiter = deferred<ControlledExecution>()
      waiters.set(index, waiter)
      return waiter.promise
    },
    getMaximumConcurrency: () => maximumConcurrency,
  }
}

function createRegistryHarness(): {
  readonly registry: ResourceBundleRegistry
  createBundle(fileNames: readonly string[]): ResourceBundle
} {
  let batchOrdinal = 0
  let bundleOrdinal = 0
  const registry = new ResourceBundleRegistry({
    batchIdFactory: () =>
      `batch-${++batchOrdinal}` as BatchId,
    bundleIdFactory: () =>
      `bundle-${++bundleOrdinal}` as ResourceBundleId,
  })

  return {
    registry,
    createBundle(fileNames) {
      const result = registry.create(
        fileNames.map(
          (fileName, index) =>
            new File(
              [new Uint8Array([index + 1, index + 2, index + 3])],
              fileName,
            ),
        ),
      )

      if (!result.ok) {
        throw new Error(result.error.userMessage)
      }

      return result.bundle
    },
  }
}

function createQueue(
  registry: ResourceBundleRegistry,
  executor: LoadQueueExecutor,
  initialWorkspaceGeneration = 0,
): ModelLoadQueue {
  let queueOrdinal = 0

  return new ModelLoadQueue({
    registry,
    executor,
    initialWorkspaceGeneration,
    queueItemIdFactory: () =>
      `queue-${++queueOrdinal}` as QueueItemId,
  })
}

function waitForIdle(queue: ModelLoadQueue): Promise<void> {
  const idle = deferred<void>()
  let unsubscribe = (): void => undefined

  unsubscribe = queue.subscribe((event) => {
    if (event.type === 'idle') {
      unsubscribe()
      idle.resolve()
    }
  })

  return idle.promise
}

function getItem(
  queue: ModelLoadQueue,
  queueItemId: QueueItemId,
): Readonly<LoadQueueItem> {
  const item = queue
    .getSnapshot()
    .find((candidate) => candidate.queueItemId === queueItemId)

  if (item === undefined) {
    throw new Error(`Missing queue item ${queueItemId}`)
  }

  return item
}

function containsFile(value: unknown, visited = new WeakSet<object>()): boolean {
  if (value instanceof File) {
    return true
  }
  if (value === null || typeof value !== 'object' || visited.has(value)) {
    return false
  }

  visited.add(value)
  return Reflect.ownKeys(value).some((key) =>
    containsFile(Reflect.get(value, key), visited),
  )
}

async function flushQueueContinuation(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('ModelLoadQueue', () => {
  it('stores DTO-only items and asks the retained bundle to recover each attempt', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['models/triangle.glb'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)
    const createAttempt = vi.spyOn(bundle, 'createAttempt')

    const result = queue.appendBatch(bundle)
    const call = await controlled.waitForCall(0)
    const snapshot = queue.getSnapshot()

    expect(result).toEqual({
      batchId: bundle.batchId,
      queuedItemIds: ['queue-1'],
      unrecognizedFiles: [],
      warnings: [],
    })
    expect(snapshot).toHaveLength(1)
    expect(containsFile(snapshot)).toBe(false)
    expect(containsFile(call.item)).toBe(false)
    expect(createAttempt).toHaveBeenCalledTimes(1)
    expect(createAttempt).toHaveBeenCalledWith(call.item.mainFile)
    expect(call.item.mainFile).toMatchObject({
      displayName: 'models/triangle.glb',
      extension: 'glb',
    })

    const idle = waitForIdle(queue)
    call.gate.resolve()
    await idle

    expect(registry.get(bundle.bundleId)).toBeUndefined()
  })

  it('keeps maximum concurrency at one and preserves stable cross-batch append order', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const firstBundle = createBundle(['first.glb', 'second.obj'])
    const secondBundle = createBundle(['third.fbx'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)

    queue.appendBatch(firstBundle)
    const first = await controlled.waitForCall(0)
    queue.appendBatch(secondBundle)
    await flushQueueContinuation()

    expect(controlled.calls).toHaveLength(1)

    first.gate.resolve()
    const second = await controlled.waitForCall(1)
    expect(controlled.calls).toHaveLength(2)

    second.gate.resolve()
    const third = await controlled.waitForCall(2)
    expect(
      controlled.calls.map((call) => call.item.mainFile.displayName),
    ).toEqual(['first.glb', 'second.obj', 'third.fbx'])
    expect(controlled.getMaximumConcurrency()).toBe(1)

    const idle = waitForIdle(queue)
    third.gate.resolve()
    await idle

    expect(queue.getSnapshot().map((item) => item.status)).toEqual([
      'succeeded',
      'succeeded',
      'succeeded',
    ])
  })

  it('continues after failure, structures unknown errors, and retains only retryable references', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['broken.glb', 'valid.gltf'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)
    const originalCreateAttempt = bundle.createAttempt.bind(bundle)
    const attempts: ResourceAttempt[] = []

    vi.spyOn(bundle, 'createAttempt').mockImplementation((mainFile) => {
      const attempt = originalCreateAttempt(mainFile)
      vi.spyOn(attempt, 'dispose')
      attempts.push(attempt)
      return attempt
    })

    const appendResult = queue.appendBatch(bundle)
    const first = await controlled.waitForCall(0)
    first.gate.reject(new Error('parser exploded'))
    const second = await controlled.waitForCall(1)

    const failed = getItem(queue, appendResult.queuedItemIds[0]!)
    expect(failed.status).toBe('failed')
    expect(failed.error).toEqual({
      code: 'MODEL_PARSE_FAILED',
      severity: 'blocking',
      scope: {
        kind: 'queue-item',
        queueItemId: appendResult.queuedItemIds[0],
      },
      userMessage: 'The model could not be parsed.',
      technicalMessage: 'parser exploded',
      resourcePath: 'broken.glb',
      recoverable: true,
    })
    expect(attempts[0]?.dispose).toHaveBeenCalledTimes(1)

    const idle = waitForIdle(queue)
    second.gate.resolve()
    await idle

    expect(attempts[1]?.dispose).toHaveBeenCalledTimes(1)
    expect(registry.get(bundle.bundleId)).toBe(bundle)

    queue.remove(appendResult.queuedItemIds[0]!)

    expect(registry.get(bundle.bundleId)).toBeUndefined()
  })

  it('treats a null rejection reason as a structured retryable failure', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['null-rejection.glb'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)
    const result = queue.appendBatch(bundle)
    const call = await controlled.waitForCall(0)
    const idle = waitForIdle(queue)

    call.gate.reject(null)
    await idle

    expect(getItem(queue, result.queuedItemIds[0]!)).toMatchObject({
      status: 'failed',
      error: {
        code: 'MODEL_PARSE_FAILED',
        technicalMessage: 'null',
        recoverable: true,
      },
    })
    expect(registry.get(bundle.bundleId)).toBe(bundle)

    queue.remove(result.queuedItemIds[0]!)
    expect(registry.get(bundle.bundleId)).toBeUndefined()
  })

  it('rolls back a retained reference when bundle identity validation fails', () => {
    const { registry, createBundle } = createRegistryHarness()
    const registeredBundle = createBundle(['registered.glb'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)
    const mismatchedBundle: ResourceBundle = {
      batchId: registeredBundle.batchId,
      bundleId: registeredBundle.bundleId,
      listMainFiles: () => registeredBundle.listMainFiles(),
      createAttempt: vi.fn(),
      release: vi.fn(),
    }

    expect(() => queue.appendBatch(mismatchedBundle)).toThrow(
      `ResourceBundle identity mismatch: ${registeredBundle.bundleId}`,
    )
    expect(queue.getSnapshot()).toEqual([])
    expect(registry.get(registeredBundle.bundleId)).toBeUndefined()
  })

  it('retries only failed items at the tail with a fresh operation token and attempt', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['retry.glb', 'ahead.obj'])
    const controlled = createControlledExecutor()
    const retain = vi.spyOn(registry, 'retain')
    const queue = createQueue(registry, controlled.executor, 3)
    const result = queue.appendBatch(bundle)
    const retryId = result.queuedItemIds[0]!
    const aheadId = result.queuedItemIds[1]!
    const first = await controlled.waitForCall(0)

    expect(first.context).toMatchObject({
      workspaceGeneration: 3,
      operationId: `${retryId}:0`,
    })

    first.gate.reject(new Error('first failure'))
    const ahead = await controlled.waitForCall(1)

    queue.retry(aheadId)
    expect(getItem(queue, aheadId).attempt).toBe(0)
    queue.retry(retryId)

    expect(queue.getSnapshot().map((item) => item.queueItemId)).toEqual([
      aheadId,
      retryId,
    ])
    expect(getItem(queue, retryId)).toMatchObject({
      attempt: 1,
      status: 'queued',
      phase: 'waiting',
      progress: null,
      error: null,
    })
    expect(retain).toHaveBeenCalledTimes(2)

    ahead.gate.resolve()
    const retry = await controlled.waitForCall(2)

    expect(retry.item.queueItemId).toBe(retryId)
    expect(retry.item.attempt).toBe(1)
    expect(retry.context).toMatchObject({
      workspaceGeneration: 3,
      operationId: `${retryId}:1`,
    })

    retry.context.reportPhase('parsing')
    retry.context.reportProgress(0.4)
    expect(getItem(queue, retryId)).toMatchObject({
      phase: 'parsing',
      progress: 0.4,
    })

    const idle = waitForIdle(queue)
    retry.gate.resolve()
    await idle

    expect(getItem(queue, retryId)).toMatchObject({
      status: 'succeeded',
      attempt: 1,
      phase: 'finished',
      progress: 1,
    })
    expect(registry.get(bundle.bundleId)).toBeUndefined()
  })

  it('removes queued items but never removes loading or succeeded history', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['active.glb', 'queued.obj'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)
    const result = queue.appendBatch(bundle)
    const activeId = result.queuedItemIds[0]!
    const queuedId = result.queuedItemIds[1]!
    const active = await controlled.waitForCall(0)

    queue.remove(activeId)
    expect(getItem(queue, activeId).status).toBe('loading')

    queue.remove(queuedId)
    expect(
      queue.getSnapshot().some((item) => item.queueItemId === queuedId),
    ).toBe(false)
    expect(registry.get(bundle.bundleId)).toBe(bundle)

    const idle = waitForIdle(queue)
    active.gate.resolve()
    await idle

    queue.remove(activeId)
    expect(getItem(queue, activeId).status).toBe('succeeded')
    expect(registry.get(bundle.bundleId)).toBeUndefined()
  })

  it('classifies OperationCancelled without a parse error and proceeds', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['cancelled.glb', 'next.obj'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)
    const result = queue.appendBatch(bundle)
    const first = await controlled.waitForCall(0)

    first.gate.reject(new OperationCancelled('workspace changed'))
    const second = await controlled.waitForCall(1)

    expect(getItem(queue, result.queuedItemIds[0]!)).toMatchObject({
      status: 'cancelled',
      phase: 'finished',
      progress: null,
      error: null,
    })

    queue.remove(result.queuedItemIds[0]!)
    expect(queue.getSnapshot()).toHaveLength(1)

    const idle = waitForIdle(queue)
    second.gate.resolve()
    await idle

    expect(registry.get(bundle.bundleId)).toBeUndefined()
  })

  it('cancels selected pending items idempotently while leaving the active item alone', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['active.glb', 'cancel-me.gltf', 'also.glb'])
    const controlled = createControlledExecutor()
    const releaseReference = vi.spyOn(registry, 'releaseReference')
    const queue = createQueue(registry, controlled.executor)
    const result = queue.appendBatch(bundle)
    const active = await controlled.waitForCall(0)
    const cancelId = result.queuedItemIds[1]!
    const remainingId = result.queuedItemIds[2]!

    queue.cancelPending((item) => item.queueItemId === cancelId)
    queue.cancelPending((item) => item.queueItemId === cancelId)

    expect(getItem(queue, result.queuedItemIds[0]!).status).toBe('loading')
    expect(getItem(queue, cancelId)).toMatchObject({
      status: 'cancelled',
      error: null,
    })
    expect(getItem(queue, remainingId).status).toBe('queued')
    expect(
      releaseReference.mock.calls.filter(([, referenceId]) =>
        referenceId === cancelId,
      ),
    ).toHaveLength(1)

    queue.remove(cancelId)
    queue.cancelPending()
    expect(queue.getSnapshot()).toHaveLength(2)
    expect(getItem(queue, remainingId).status).toBe('cancelled')

    const idle = waitForIdle(queue)
    active.gate.resolve()
    await idle

    expect(controlled.calls).toHaveLength(1)
    expect(registry.get(bundle.bundleId)).toBeUndefined()
  })

  it('clears non-active history atomically and quarantines a late active rejection', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['failed.glb', 'active.gltf', 'queued.obj'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor, 4)
    const events: QueueEvent[] = []
    queue.subscribe((event) => events.push(event))
    queue.appendBatch(bundle)
    const failed = await controlled.waitForCall(0)

    failed.gate.reject(new Error('visible before reset'))
    const active = await controlled.waitForCall(1)
    active.context.reportPhase('parsing')
    active.context.reportProgress(0.25)

    queue.clearForWorkspaceReset(7)

    expect(queue.getSnapshot()).toHaveLength(1)
    expect(queue.getSnapshot()[0]).toMatchObject({
      queueItemId: active.item.queueItemId,
      status: 'loading',
      phase: 'parsing',
      progress: 0.25,
    })
    expect(registry.get(bundle.bundleId)).toBe(bundle)

    active.context.reportPhase('committing')
    active.context.reportProgress(0.9)
    expect(queue.getSnapshot()[0]).toMatchObject({
      phase: 'parsing',
      progress: 0.25,
    })

    const idle = waitForIdle(queue)
    active.gate.reject(new Error('late parser rejection'))
    await idle

    expect(queue.getSnapshot()).toHaveLength(1)
    expect(queue.getSnapshot()[0]).toMatchObject({
      status: 'cancelled',
      phase: 'finished',
      progress: null,
      error: null,
    })
    expect(
      queue
        .getSnapshot()
        .some((item) =>
          item.error?.technicalMessage?.includes('late parser rejection'),
        ),
    ).toBe(false)
    expect(controlled.calls).toHaveLength(2)
    expect(registry.get(bundle.bundleId)).toBeUndefined()
    expect(events.at(-1)).toEqual({ type: 'idle' })
  })

  it('returns deeply immutable snapshots and does not leak listener state or Files', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['active.glb', 'queued.obj'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)
    const events: QueueEvent[] = []
    const unsubscribe = queue.subscribe((event) => {
      events.push(event)
      Reflect.set(event as object, 'type', 'tampered')
    })

    queue.appendBatch(bundle)
    const active = await controlled.waitForCall(0)
    const snapshot = queue.getSnapshot()

    expect(Object.isFrozen(snapshot)).toBe(true)
    expect(Object.isFrozen(snapshot[0])).toBe(true)
    expect(Object.isFrozen(snapshot[0]?.mainFile)).toBe(true)
    expect(Object.isFrozen(snapshot[0]?.warnings)).toBe(true)
    expect(containsFile(snapshot)).toBe(false)

    expect(
      Reflect.set(snapshot[0] as object, 'status', 'failed'),
    ).toBe(false)
    expect(
      Reflect.set(
        snapshot[0]!.mainFile as object,
        'displayName',
        'changed',
      ),
    ).toBe(false)
    expect(getItem(queue, snapshot[0]!.queueItemId)).toMatchObject({
      status: 'loading',
      mainFile: { displayName: 'active.glb' },
    })
    expect(events[0]).toEqual({
      type: 'batch-added',
      batchId: bundle.batchId,
    })

    unsubscribe()
    const eventCount = events.length
    queue.cancelPending()
    expect(events).toHaveLength(eventCount)

    const idle = waitForIdle(queue)
    active.gate.resolve()
    await idle
  })

  it('disposes queued and active references exactly once even when dispose repeats', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['active.glb', 'queued.obj'])
    const controlled = createControlledExecutor()
    const releaseReference = vi.spyOn(registry, 'releaseReference')
    const queue = createQueue(registry, controlled.executor)
    const result = queue.appendBatch(bundle)
    const active = await controlled.waitForCall(0)

    queue.dispose()
    queue.dispose()

    active.gate.reject(new Error('late after dispose'))
    await active.finished
    await flushQueueContinuation()

    for (const queueItemId of result.queuedItemIds) {
      expect(
        releaseReference.mock.calls.filter(([, referenceId]) =>
          referenceId === queueItemId,
        ),
      ).toHaveLength(1)
    }
    expect(registry.get(bundle.bundleId)).toBeUndefined()
    expect(() => queue.appendBatch(bundle)).toThrow(
      'ModelLoadQueue has been disposed',
    )
  })
})
