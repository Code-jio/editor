import type { LoadPhase, LoadQueueItemDto, QueueItemStatus } from '@/types/editor'

export interface ModelLoadingProgress {
  fileName: string
  phase: LoadPhase
  phaseProgress: number | null
  total: number
  settled: number
  succeeded: number
  failed: number
  cancelled: number
}

function isPending(status: QueueItemStatus): boolean {
  return status === 'queued' || status === 'loading'
}

function attemptKey(item: LoadQueueItemDto): string {
  return JSON.stringify([item.queueItemId, item.attempt])
}

/** Track one continuous loading window, without counting older queue history. */
export function createModelLoadingProgressTracker(): {
  update: (
    items: readonly LoadQueueItemDto[],
    workspaceGeneration: number,
  ) => ModelLoadingProgress | null
} {
  const participants = new Map<string, QueueItemStatus>()
  const suppressed = new Set<string>()
  let previousPending = new Set<string>()
  let previousGeneration: number | undefined

  return {
    update(items, workspaceGeneration) {
      const current = new Map(items.map((item) => [attemptKey(item), item]))
      const pending = new Set(
        [...current].filter(([, item]) => isPending(item.status)).map(([key]) => key),
      )

      if (previousGeneration !== undefined && previousGeneration !== workspaceGeneration) {
        participants.clear()
        // Reset can publish a new generation before the old parser has stopped.
        for (const key of previousPending) suppressed.add(key)
      }
      previousGeneration = workspaceGeneration
      previousPending = pending
      for (const key of suppressed) {
        if (!pending.has(key)) suppressed.delete(key)
      }

      for (const [key, status] of participants) {
        const item = current.get(key)
        if (item !== undefined) participants.set(key, item.status)
        else if (isPending(status)) participants.set(key, 'cancelled')
      }

      let active: LoadQueueItemDto | undefined
      for (const key of pending) {
        if (suppressed.has(key)) continue
        const item = current.get(key)!
        participants.set(key, item.status)
        if (
          active === undefined
          || (item.status === 'loading' && active.status !== 'loading')
          || (item.status === active.status && item.stableOrder < active.stableOrder)
        ) {
          active = item
        }
      }

      if (active === undefined) {
        participants.clear()
        return null
      }

      let succeeded = 0
      let failed = 0
      let cancelled = 0
      for (const status of participants.values()) {
        if (status === 'succeeded') succeeded += 1
        else if (status === 'failed') failed += 1
        else if (status === 'cancelled') cancelled += 1
      }
      const phaseProgress = active.phase === 'parsing'
        && active.progress !== null
        && Number.isFinite(active.progress)
        ? Math.min(1, Math.max(0, active.progress))
        : null

      return {
        fileName: active.mainFileName,
        phase: active.phase,
        phaseProgress,
        total: participants.size,
        settled: succeeded + failed + cancelled,
        succeeded,
        failed,
        cancelled,
      }
    },
  }
}
