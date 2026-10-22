import { describe, expect, it, vi } from 'vitest'

import {
  ModelLoadQueue,
  OperationCancelled,
  type ImportContext,
  type LoadQueueExecutor,
  type QueueCleanupDiagnostic,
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

function getCleanupDiagnostics(
  queue: ModelLoadQueue,
): readonly QueueCleanupDiagnostic[] {
  return queue.getDiagnostics()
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
  it('keeps progress scoped to its phase and sanitizes non-finite or out-of-range reports', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)
    queue.appendBatch(createBundle(['progress.glb']))
    const call = await controlled.waitForCall(0)
    const snapshot = () => getItem(queue, call.item.queueItemId)
    call.context.reportPhase('parsing')
    call.context.reportProgress(0.4)
    call.context.reportPhase('parsing')
    expect(snapshot().progress).toBe(0.4)
    call.context.reportProgress(1)
    call.context.reportPhase('committing')
    expect(snapshot()).toMatchObject({ phase: 'committing', progress: null })
    for (const progress of [NaN, Infinity, -Infinity, null]) {
      call.context.reportProgress(progress)
      expect(snapshot().progress).toBeNull()
    }
    call.context.reportProgress(-0.2)
    expect(snapshot().progress).toBe(0)
    call.context.reportProgress(1.2)
    expect(snapshot().progress).toBe(1)
    const idle = waitForIdle(queue)
    call.gate.resolve()
    await idle
    expect(snapshot()).toMatchObject({ status: 'succeeded', phase: 'finished', progress: 1 })
    queue.dispose()
  })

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

  it.each([
    {
      label: 'a revoked Proxy',
      createReason() {
        const revocable = Proxy.revocable({}, {})
        revocable.revoke()
        return revocable.proxy
      },
    },
    {
      label: 'an object whose error fields throw',
      createReason() {
        return new Proxy(
          {},
          {
            get(_target, property) {
              if (property === 'code') {
                throw new Error('error field access escaped')
              }
              return undefined
            },
          },
        )
      },
    },
  ])(
    'turns $label into a structured failure and continues pumping',
    async ({ createReason }) => {
      const { registry, createBundle } = createRegistryHarness()
      const bundle = createBundle(['hostile.glb', 'next.obj'])
      const controlled = createControlledExecutor()
      const queue = createQueue(registry, controlled.executor)
      const unhandledRejections: unknown[] = []
      const onUnhandledRejection = (reason: unknown): void => {
        unhandledRejections.push(reason)
      }
      const events: QueueEvent[] = []
      const result = queue.appendBatch(bundle)
      queue.subscribe((event) => events.push(event))
      process.on('unhandledRejection', onUnhandledRejection)

      try {
        const first = await controlled.waitForCall(0)
        first.gate.reject(createReason())
        await first.finished
        await flushQueueContinuation()
        await new Promise<void>((resolve) => {
          setImmediate(resolve)
        })

        expect(getItem(queue, result.queuedItemIds[0]!)).toMatchObject({
          status: 'failed',
          error: {
            code: 'MODEL_PARSE_FAILED',
            recoverable: true,
          },
        })
        expect(
          getItem(queue, result.queuedItemIds[0]!).error?.technicalMessage,
        ).toEqual(expect.any(String))
        expect(controlled.calls).toHaveLength(2)
        expect(controlled.getMaximumConcurrency()).toBe(1)

        controlled.calls[1]!.gate.resolve()
        await controlled.calls[1]!.finished
        await flushQueueContinuation()

        expect(queue.getSnapshot().map((item) => item.status)).toEqual([
          'failed',
          'succeeded',
        ])
        expect(events.at(-1)).toEqual({ type: 'idle' })
        expect(unhandledRejections).toEqual([])
      } finally {
        process.off('unhandledRejection', onUnhandledRejection)
        for (const call of controlled.calls) {
          call.gate.resolve()
        }
        await flushQueueContinuation()
        queue.dispose()
      }
    },
  )

  it('rolls back a retained reference when bundle identity validation fails', () => {
    const { registry, createBundle } = createRegistryHarness()
    const registeredBundle = createBundle(['registered.glb'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)
    const mismatchedBundle: ResourceBundle = {
      batchId: registeredBundle.batchId,
      bundleId: registeredBundle.bundleId,
      listMainFiles: () => registeredBundle.listMainFiles(),
      addDependencies: vi.fn(),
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
    expect(getItem(queue, retryId).stableOrder).toBeGreaterThan(
      getItem(queue, aheadId).stableOrder,
    )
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

  it('clears active identity before a terminal listener resets the workspace', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['terminal-reset.glb'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)
    const events: QueueEvent[] = []
    let resetRequested = false

    queue.subscribe((event) => {
      events.push(event)
      if (
        !resetRequested
        && event.type === 'item-updated'
        && queue.getSnapshot()[0]?.status === 'succeeded'
      ) {
        resetRequested = true
        queue.clearForWorkspaceReset(9)
      }
    })

    queue.appendBatch(bundle)
    const call = await controlled.waitForCall(0)
    call.gate.resolve()
    await call.finished
    await flushQueueContinuation()
    await new Promise<void>((resolve) => {
      setImmediate(resolve)
    })

    expect(resetRequested).toBe(true)
    expect(queue.getSnapshot()).toEqual([])
    expect(
      events.filter((event) => event.type === 'idle'),
    ).toHaveLength(1)
    expect(registry.get(bundle.bundleId)).toBeUndefined()

    const itemUpdateCount = events.filter(
      (event) => event.type === 'item-updated',
    ).length
    call.context.reportPhase('committing')
    call.context.reportProgress(0.25)
    expect(
      events.filter((event) => event.type === 'item-updated'),
    ).toHaveLength(itemUpdateCount)
    expect(queue.getSnapshot()).toEqual([])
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

    expect(active.context.signal?.aborted).toBe(true)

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

    expect(active.context.signal?.aborted).toBe(true)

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

  it('best-effort rolls back every possibly retained reference and preserves the retain error', () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['first.glb', 'second.gltf', 'third.obj'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)
    const originalRetain = registry.retain.bind(registry)
    const originalRelease = registry.releaseReference.bind(registry)
    const retainError = new Error('retain second failed')
    const cleanupError = new Error('release first failed')
    let retainCallCount = 0
    let failFirstCleanup = true

    vi.spyOn(registry, 'retain').mockImplementation(
      (bundleId, referenceId) => {
        retainCallCount += 1
        if (retainCallCount === 2) {
          throw retainError
        }
        return originalRetain(bundleId, referenceId)
      },
    )
    const releaseReference = vi
      .spyOn(registry, 'releaseReference')
      .mockImplementation((bundleId, referenceId, options) => {
        if (referenceId === 'queue-1' && failFirstCleanup) {
          failFirstCleanup = false
          throw cleanupError
        }
        originalRelease(bundleId, referenceId, options)
      })

    let thrown: unknown
    try {
      queue.appendBatch(bundle)
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(AggregateError)
    expect((thrown as AggregateError).errors).toEqual([
      retainError,
      cleanupError,
    ])
    expect((thrown as AggregateError & { cause?: unknown }).cause).toBe(
      retainError,
    )
    expect(
      releaseReference.mock.calls.map(([, referenceId]) => referenceId),
    ).toEqual(['queue-1', 'queue-2'])
    expect(queue.getSnapshot()).toEqual([])
    expect(getCleanupDiagnostics(queue)).toEqual([
      expect.objectContaining({
        code: 'RESOURCE_RELEASE_FAILED',
        stage: 'append-rollback',
        queueItemId: 'queue-1',
        technicalMessage: 'release first failed',
      }),
    ])

    queue.dispose()
    expect(registry.get(bundle.bundleId)).toBeUndefined()
  })

  it('continues cancelPending cleanup after every release failure and records diagnostics', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['active.glb', 'second.gltf', 'third.obj'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)
    const originalRelease = registry.releaseReference.bind(registry)
    let releasesMayFail = true
    const releaseReference = vi
      .spyOn(registry, 'releaseReference')
      .mockImplementation((bundleId, referenceId, options) => {
        if (releasesMayFail && referenceId !== 'queue-1') {
          throw new Error(`release ${referenceId} failed`)
        }
        originalRelease(bundleId, referenceId, options)
      })

    queue.appendBatch(bundle)
    const active = await controlled.waitForCall(0)

    expect(() => queue.cancelPending()).not.toThrow()
    expect(queue.getSnapshot().map((item) => item.status)).toEqual([
      'loading',
      'cancelled',
      'cancelled',
    ])
    expect(
      releaseReference.mock.calls.map(([, referenceId]) => referenceId),
    ).toEqual(['queue-2', 'queue-3'])
    expect(
      getCleanupDiagnostics(queue).map((diagnostic) => diagnostic.stage),
    ).toEqual(['cancel-pending', 'cancel-pending'])

    releasesMayFail = false
    queue.dispose()
    active.gate.reject(new OperationCancelled())
    await active.finished
    await flushQueueContinuation()
    expect(registry.get(bundle.bundleId)).toBeUndefined()
  })

  it('removes queue history even when release fails and retries the owned reference later', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['active.glb', 'remove.obj'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)
    const originalRelease = registry.releaseReference.bind(registry)
    let releaseMayFail = true
    vi.spyOn(registry, 'releaseReference').mockImplementation(
      (bundleId, referenceId, options) => {
        if (releaseMayFail && referenceId === 'queue-2') {
          throw new Error('remove release failed')
        }
        originalRelease(bundleId, referenceId, options)
      },
    )

    const result = queue.appendBatch(bundle)
    const active = await controlled.waitForCall(0)

    expect(() => queue.remove(result.queuedItemIds[1]!)).not.toThrow()
    expect(queue.getSnapshot().map((item) => item.queueItemId)).toEqual([
      result.queuedItemIds[0],
    ])
    expect(getCleanupDiagnostics(queue)).toContainEqual(
      expect.objectContaining({
        stage: 'remove',
        queueItemId: result.queuedItemIds[1],
      }),
    )

    releaseMayFail = false
    const idle = waitForIdle(queue)
    active.gate.resolve()
    await idle
    queue.dispose()
    expect(registry.get(bundle.bundleId)).toBeUndefined()
  })

  it('retries removed pending ownership during workspace reset before the active item settles', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['active.glb', 'remove.obj'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)
    const originalRelease = registry.releaseReference.bind(registry)
    let releaseMayFail = true
    const releaseReference = vi
      .spyOn(registry, 'releaseReference')
      .mockImplementation((bundleId, referenceId, options) => {
        if (releaseMayFail && referenceId === 'queue-2') {
          throw new Error('remove release failed')
        }
        originalRelease(bundleId, referenceId, options)
      })
    const events: QueueEvent[] = []
    queue.subscribe((event) => events.push(event))

    const result = queue.appendBatch(bundle)
    const active = await controlled.waitForCall(0)

    queue.remove(result.queuedItemIds[1]!)
    releaseMayFail = false

    expect(() => queue.clearForWorkspaceReset(9)).not.toThrow()
    expect(
      releaseReference.mock.calls.filter(([, referenceId]) =>
        referenceId === result.queuedItemIds[1],
      ),
    ).toHaveLength(2)
    expect(queue.getSnapshot().map((item) => item.queueItemId)).toEqual([
      result.queuedItemIds[0],
    ])
    expect(events.at(-1)).toEqual({
      type: 'item-updated',
      queueItemId: result.queuedItemIds[0],
    })

    const idle = waitForIdle(queue)
    active.gate.resolve()
    await idle

    expect(registry.get(bundle.bundleId)).toBeUndefined()
    expect(
      releaseReference.mock.calls.filter(([, referenceId]) =>
        referenceId === result.queuedItemIds[1],
      ),
    ).toHaveLength(2)
  })

  it('keeps failed reset cleanup pending until the active terminal cleanup retries it', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['active.glb', 'remove.obj'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)
    const originalRelease = registry.releaseReference.bind(registry)
    let releaseMayFail = true
    const releaseReference = vi
      .spyOn(registry, 'releaseReference')
      .mockImplementation((bundleId, referenceId, options) => {
        if (releaseMayFail && referenceId === 'queue-2') {
          throw new Error('pending release remains unavailable')
        }
        originalRelease(bundleId, referenceId, options)
      })

    const result = queue.appendBatch(bundle)
    const active = await controlled.waitForCall(0)

    queue.remove(result.queuedItemIds[1]!)
    expect(() => queue.clearForWorkspaceReset(9)).not.toThrow()
    expect(
      releaseReference.mock.calls.filter(([, referenceId]) =>
        referenceId === result.queuedItemIds[1],
      ),
    ).toHaveLength(2)
    expect(getCleanupDiagnostics(queue)).toContainEqual(
      expect.objectContaining({
        stage: 'workspace-reset',
        queueItemId: result.queuedItemIds[1],
      }),
    )
    expect(registry.get(bundle.bundleId)).toBe(bundle)

    releaseMayFail = false
    const idle = waitForIdle(queue)
    active.gate.resolve()
    await idle

    expect(registry.get(bundle.bundleId)).toBeUndefined()
    expect(
      releaseReference.mock.calls.filter(([, referenceId]) =>
        referenceId === result.queuedItemIds[1],
      ),
    ).toHaveLength(3)
  })

  it('clears all non-active history despite release failures and retries pending ownership on dispose', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['active.glb', 'second.gltf', 'third.obj'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)
    const originalRelease = registry.releaseReference.bind(registry)
    let releasesMayFail = true
    const releaseReference = vi
      .spyOn(registry, 'releaseReference')
      .mockImplementation((bundleId, referenceId, options) => {
        if (releasesMayFail && referenceId !== 'queue-1') {
          throw new Error(`clear ${referenceId} failed`)
        }
        originalRelease(bundleId, referenceId, options)
      })

    queue.appendBatch(bundle)
    const active = await controlled.waitForCall(0)

    expect(() => queue.clearForWorkspaceReset(9)).not.toThrow()
    expect(queue.getSnapshot().map((item) => item.queueItemId)).toEqual([
      'queue-1',
    ])
    expect(
      releaseReference.mock.calls.map(([, referenceId]) => referenceId),
    ).toEqual(['queue-2', 'queue-3'])
    expect(
      getCleanupDiagnostics(queue).map((diagnostic) => diagnostic.stage),
    ).toEqual(['workspace-reset', 'workspace-reset'])

    releasesMayFail = false
    active.gate.reject(new Error('late result'))
    await active.finished
    await flushQueueContinuation()
    queue.dispose()
    expect(registry.get(bundle.bundleId)).toBeUndefined()
  })

  it('makes dispose best-effort and retries unresolved releases on repeated calls', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['active.glb', 'second.gltf', 'third.obj'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)
    const originalRelease = registry.releaseReference.bind(registry)
    let releasesMayFail = true
    const releaseReference = vi
      .spyOn(registry, 'releaseReference')
      .mockImplementation((bundleId, referenceId, options) => {
        if (releasesMayFail && referenceId !== 'queue-1') {
          throw new Error(`dispose ${referenceId} failed`)
        }
        originalRelease(bundleId, referenceId, options)
      })

    queue.appendBatch(bundle)
    const active = await controlled.waitForCall(0)

    expect(() => queue.dispose()).not.toThrow()
    expect(
      releaseReference.mock.calls.map(([, referenceId]) => referenceId),
    ).toEqual(['queue-2', 'queue-3'])
    expect(
      getCleanupDiagnostics(queue).map((diagnostic) => diagnostic.stage),
    ).toEqual(['dispose', 'dispose'])

    releasesMayFail = false
    expect(() => queue.dispose()).not.toThrow()
    expect(
      releaseReference.mock.calls.filter(([, referenceId]) =>
        referenceId === 'queue-2',
      ),
    ).toHaveLength(2)
    expect(
      releaseReference.mock.calls.filter(([, referenceId]) =>
        referenceId === 'queue-3',
      ),
    ).toHaveLength(2)

    active.gate.reject(new OperationCancelled())
    await active.finished
    await flushQueueContinuation()
    expect(registry.get(bundle.bundleId)).toBeUndefined()
  })

  it.each([
    {
      label: 'success',
      settle(call: ControlledExecution) {
        call.gate.resolve()
      },
      expectedStatus: 'succeeded',
      expectedStage: 'terminal-success',
    },
    {
      label: 'cancellation',
      settle(call: ControlledExecution) {
        call.gate.reject(new OperationCancelled())
      },
      expectedStatus: 'cancelled',
      expectedStage: 'terminal-cancel',
    },
  ] as const)(
    'finishes $label and emits idle when terminal release fails',
    async ({ settle, expectedStatus, expectedStage }) => {
      const { registry, createBundle } = createRegistryHarness()
      const bundle = createBundle(['terminal.glb'])
      const controlled = createControlledExecutor()
      const queue = createQueue(registry, controlled.executor)
      const originalRelease = registry.releaseReference.bind(registry)
      let releaseMayFail = true
      vi.spyOn(registry, 'releaseReference').mockImplementation(
        (bundleId, referenceId, options) => {
          if (releaseMayFail) {
            throw new Error('terminal release failed')
          }
          originalRelease(bundleId, referenceId, options)
        },
      )
      const events: QueueEvent[] = []
      queue.subscribe((event) => events.push(event))
      queue.appendBatch(bundle)
      const call = await controlled.waitForCall(0)

      settle(call)
      await call.finished
      await flushQueueContinuation()

      expect(queue.getSnapshot()[0]).toMatchObject({
        status: expectedStatus,
        warnings: [
          expect.objectContaining({
            code: 'RESOURCE_RELEASE_FAILED',
          }),
        ],
      })
      expect(events.at(-1)).toEqual({ type: 'idle' })
      expect(getCleanupDiagnostics(queue)).toContainEqual(
        expect.objectContaining({
          stage: expectedStage,
          technicalMessage: 'terminal release failed',
        }),
      )

      releaseMayFail = false
      queue.dispose()
      expect(registry.get(bundle.bundleId)).toBeUndefined()
    },
  )

  it('finishes failed state and emits idle when retryable retention notification throws', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const bundle = createBundle(['failure.glb'])
    const controlled = createControlledExecutor()
    const queue = createQueue(registry, controlled.executor)
    const originalRelease = registry.releaseReference.bind(registry)
    let retryableNotificationMayFail = true
    vi.spyOn(registry, 'releaseReference').mockImplementation(
      (bundleId, referenceId, options) => {
        if (retryableNotificationMayFail && options?.retryable === true) {
          throw new Error('retryable notification failed')
        }
        originalRelease(bundleId, referenceId, options)
      },
    )
    const events: QueueEvent[] = []
    queue.subscribe((event) => events.push(event))
    const result = queue.appendBatch(bundle)
    const call = await controlled.waitForCall(0)

    call.gate.reject(new Error('parse failed'))
    await call.finished
    await flushQueueContinuation()

    expect(getItem(queue, result.queuedItemIds[0]!)).toMatchObject({
      status: 'failed',
      error: {
        technicalMessage: 'parse failed',
      },
      warnings: [
        expect.objectContaining({
          code: 'RESOURCE_RELEASE_FAILED',
        }),
      ],
    })
    expect(events.at(-1)).toEqual({ type: 'idle' })
    expect(getCleanupDiagnostics(queue)).toContainEqual(
      expect.objectContaining({
        stage: 'retain-retryable',
        technicalMessage: 'retryable notification failed',
      }),
    )

    retryableNotificationMayFail = false
    queue.remove(result.queuedItemIds[0]!)
    expect(registry.get(bundle.bundleId)).toBeUndefined()
  })

  it.each([
    {
      label: 'an Error whose message getter throws',
      createThrownValue() {
        const error = new Error('hidden message')
        Object.defineProperty(error, 'message', {
          get() {
            throw new Error('message getter escaped')
          },
        })
        return error
      },
      expectedMessage: 'Unknown cleanup error',
    },
    {
      label: 'a revoked Proxy',
      createThrownValue() {
        const revocable = Proxy.revocable({}, {})
        revocable.revoke()
        return revocable.proxy
      },
      expectedMessage: 'Unknown cleanup error',
    },
    {
      label: 'a value whose JSON serialization throws',
      createThrownValue() {
        return {
          toJSON() {
            throw new Error('JSON serialization escaped')
          },
          toString() {
            return 'safe string fallback'
          },
        }
      },
      expectedMessage: 'safe string fallback',
    },
    {
      label: 'a value whose JSON and string conversion both throw',
      createThrownValue() {
        return {
          toJSON() {
            throw new Error('JSON serialization escaped')
          },
          [Symbol.toPrimitive]() {
            throw new Error('string conversion escaped')
          },
        }
      },
      expectedMessage: 'Unknown cleanup error',
    },
  ])(
    'keeps terminal cleanup total for $label',
    async ({ createThrownValue, expectedMessage }) => {
      const { registry, createBundle } = createRegistryHarness()
      const bundle = createBundle(['terminal.glb'])
      const controlled = createControlledExecutor()
      const originalRelease = registry.releaseReference.bind(registry)
      const unhandledRejections: unknown[] = []
      const onUnhandledRejection = (reason: unknown): void => {
        unhandledRejections.push(reason)
      }
      let releaseMayFail = true
      const queueRegistry = {
        get: registry.get.bind(registry),
        retain: registry.retain.bind(registry),
        releaseReference(
          bundleId: ResourceBundleId,
          referenceId: string,
          options?: { readonly retryable?: boolean },
        ) {
          if (releaseMayFail) {
            throw createThrownValue()
          }
          originalRelease(bundleId, referenceId, options)
        },
      } as unknown as ResourceBundleRegistry
      const queue = createQueue(queueRegistry, controlled.executor)

      const events: QueueEvent[] = []
      queue.subscribe((event) => events.push(event))
      process.on('unhandledRejection', onUnhandledRejection)

      try {
        queue.appendBatch(bundle)
        const call = await controlled.waitForCall(0)
        call.gate.resolve()
        await call.finished
        await flushQueueContinuation()
        await new Promise<void>((resolve) => {
          setImmediate(resolve)
        })

        expect(queue.getSnapshot()[0]).toMatchObject({
          status: 'succeeded',
          warnings: [
            expect.objectContaining({
              code: 'RESOURCE_RELEASE_FAILED',
            }),
          ],
        })
        expect(events.at(-1)).toEqual({ type: 'idle' })
        expect(getCleanupDiagnostics(queue)).toContainEqual(
          expect.objectContaining({
            stage: 'terminal-success',
            technicalMessage: expectedMessage,
          }),
        )
        expect(unhandledRejections).toEqual([])
      } finally {
        process.off('unhandledRejection', onUnhandledRejection)
        releaseMayFail = false
        queue.dispose()
      }

      expect(registry.get(bundle.bundleId)).toBeUndefined()
    },
  )
})

describe('import cancellation signals', () => {
  it('terminates active work on reset and gives the next import a fresh signal', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const signals: AbortSignal[] = []
    const executor: LoadQueueExecutor = async (_item, _attempt, context) => {
      const signal = context.signal!
      signals.push(signal)
      if (signals.length === 1) {
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      }
    }
    const queue = createQueue(registry, executor)
    queue.appendBatch(createBundle(['active.step']))
    expect(signals).toHaveLength(1)
    const idle = waitForIdle(queue)
    queue.clearForWorkspaceReset(1)
    await idle
    expect(queue.getSnapshot()[0]?.status).toBe('cancelled')
    const secondIdle = waitForIdle(queue)
    queue.appendBatch(createBundle(['next.ifc']))
    await secondIdle
    expect(signals).toHaveLength(2)
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBe(false)
    expect(queue.getSnapshot().at(-1)?.status).toBe('succeeded')
    queue.dispose()
  })

  it('does not start a parser when a synchronous loading listener resets the workspace', async () => {
    const { registry, createBundle } = createRegistryHarness()
    const executor = vi.fn<LoadQueueExecutor>().mockResolvedValue(undefined)
    const queue = createQueue(registry, executor)
    let reset = false
    queue.subscribe((event) => {
      if (!reset && event.type === 'item-updated' && queue.getSnapshot()[0]?.status === 'loading') {
        reset = true
        queue.clearForWorkspaceReset(1)
      }
    })
    const idle = waitForIdle(queue)
    queue.appendBatch(createBundle(['cancel.iges']))
    await idle
    expect(executor).not.toHaveBeenCalled()
    expect(queue.getSnapshot()[0]?.status).toBe('cancelled')
    queue.dispose()
  })
})
