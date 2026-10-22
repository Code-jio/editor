import { describe, expect, it } from 'vitest'

import { createModelLoadingProgressTracker } from '@/editor/modelLoadingProgress'
import type { BatchId, LoadPhase, LoadQueueItemDto, QueueItemId, ResourceBundleId } from '@/types/editor'

function item(id: string, overrides: Partial<LoadQueueItemDto> = {}): LoadQueueItemDto {
  return {
    queueItemId: id as QueueItemId,
    batchId: 'batch' as BatchId,
    bundleId: 'bundle' as ResourceBundleId,
    mainFileName: `${id}.glb`,
    mainFileSize: 100,
    format: 'glb',
    stableOrder: 0,
    attempt: 0,
    status: 'queued',
    phase: 'waiting',
    progress: null,
    warnings: [],
    error: null,
    ...overrides,
  }
}

describe('model loading progress', () => {
  it('starts with pending files only and closes when a single model settles', () => {
    const tracker = createModelLoadingProgressTracker()
    const oldHistory = [
      item('old-success', { status: 'succeeded' }),
      item('old-failure', { status: 'failed' }),
      item('old-cancelled', { status: 'cancelled' }),
    ]
    expect(tracker.update(oldHistory, 0)).toBeNull()
    expect(tracker.update([...oldHistory, item('new')], 0)).toEqual({
      fileName: 'new.glb', phase: 'waiting', phaseProgress: null,
      total: 1, settled: 0, succeeded: 0, failed: 0, cancelled: 0,
    })
    expect(tracker.update([...oldHistory, item('new', { status: 'succeeded' })], 0)).toBeNull()
    expect(tracker.update([...oldHistory, item('new', { status: 'succeeded' }), item('next')], 0))
      .toMatchObject({ fileName: 'next.glb', total: 1, settled: 0 })
  })

  it('keeps successes and failures in the current multi-file window while work continues', () => {
    const tracker = createModelLoadingProgressTracker()
    tracker.update([item('a'), item('b'), item('c')], 2)
    expect(tracker.update([
      item('a', { status: 'succeeded' }),
      item('b', { status: 'failed' }),
      item('c', { status: 'loading', phase: 'reading' }),
    ], 2)).toMatchObject({
      fileName: 'c.glb', total: 3, settled: 2, succeeded: 1, failed: 1, cancelled: 0,
    })
    // Removing settled queue entries must not make completed work disappear.
    expect(tracker.update([item('c', { status: 'loading' })], 2))
      .toMatchObject({ total: 3, settled: 2, succeeded: 1, failed: 1 })
    expect(tracker.update([item('c', { status: 'failed' })], 2)).toBeNull()
  })

  it('adds newly queued files to an uninterrupted window without importing unrelated history', () => {
    const tracker = createModelLoadingProgressTracker()
    tracker.update([item('a')], 0)
    expect(tracker.update([
      item('a', { status: 'succeeded' }), item('b'), item('unseen-old', { status: 'succeeded' }),
    ], 0)).toMatchObject({ fileName: 'b.glb', total: 2, settled: 1 })
    expect(tracker.update([item('b'), item('c')], 0))
      .toMatchObject({ total: 3, settled: 1 })
  })

  it('counts retry attempts independently while retaining the earlier failure', () => {
    const tracker = createModelLoadingProgressTracker()
    tracker.update([item('a'), item('b')], 0)
    tracker.update([item('a', { status: 'failed' }), item('b')], 0)
    expect(tracker.update([
      item('a', { attempt: 1, stableOrder: 2 }), item('b', { status: 'loading' }),
    ], 0)).toMatchObject({ fileName: 'b.glb', total: 3, settled: 1, failed: 1 })
    expect(tracker.update([
      item('a', { attempt: 1, status: 'loading' }), item('b', { status: 'succeeded' }),
    ], 0)).toMatchObject({ fileName: 'a.glb', total: 3, settled: 2, succeeded: 1, failed: 1 })
  })

  it('starts an independent retry window after the queue became idle', () => {
    const tracker = createModelLoadingProgressTracker()
    tracker.update([item('a', { status: 'loading' })], 0)
    expect(tracker.update([item('a', { status: 'failed' })], 0)).toBeNull()
    expect(tracker.update([item('a', { attempt: 1 })], 0))
      .toMatchObject({ total: 1, settled: 0, failed: 0 })
  })

  it('counts removed pending files as cancelled and releases the window once no work remains', () => {
    const tracker = createModelLoadingProgressTracker()
    tracker.update([item('a'), item('b'), item('c')], 0)
    expect(tracker.update([item('b'), item('c', { status: 'cancelled' })], 0))
      .toMatchObject({ fileName: 'b.glb', total: 3, settled: 2, cancelled: 2 })
    expect(tracker.update([], 0)).toBeNull()
    expect(tracker.update([item('d')], 0)).toMatchObject({ total: 1, settled: 0, cancelled: 0 })
  })

  it('selects an active loader ahead of queued files and otherwise uses stable order', () => {
    const tracker = createModelLoadingProgressTracker()
    const a = item('a', { stableOrder: 1 })
    const b = item('b', { stableOrder: 2 })
    const c = item('c', { stableOrder: 3, status: 'loading', phase: 'committing' })
    expect(tracker.update([b, c, a], 0)).toMatchObject({ fileName: 'c.glb', phase: 'committing' })
    expect(tracker.update([b, { ...c, status: 'succeeded' }, a], 0))
      .toMatchObject({ fileName: 'a.glb', phase: 'waiting' })
  })

  it('shows only finite parsing progress and clamps it to the valid range', () => {
    const tracker = createModelLoadingProgressTracker()
    for (const [progress, expected] of [[0, 0], [0.42, 0.42], [1, 1], [-3, 0], [6, 1]]) {
      expect(tracker.update([item('a', { status: 'loading', phase: 'parsing', progress })], 0))
        .toMatchObject({ phaseProgress: expected })
    }
    for (const progress of [null, NaN, Infinity, -Infinity]) {
      expect(tracker.update([item('a', { status: 'loading', phase: 'parsing', progress })], 0))
        .toMatchObject({ phaseProgress: null })
    }
    const otherPhases: LoadPhase[] = ['waiting', 'reading', 'resolving-dependencies', 'committing', 'finished']
    for (const phase of otherPhases) {
      expect(tracker.update([item('a', { status: 'loading', phase, progress: 0.5 })], 0))
        .toMatchObject({ phase, phaseProgress: null })
    }
  })

  it('suppresses old pending work across reset until it leaves the queue', () => {
    const tracker = createModelLoadingProgressTracker()
    const active = item('old-active', { status: 'loading', phase: 'parsing', progress: 0.3 })
    const queued = item('old-queued')
    tracker.update([active, queued], 0)
    expect(tracker.update([active, queued], 1)).toBeNull()
    expect(tracker.update([active], 1)).toBeNull()
    expect(tracker.update([{ ...active, progress: 0.8 }], 1)).toBeNull()
    expect(tracker.update([active, item('new')], 1))
      .toMatchObject({ fileName: 'new.glb', total: 1, settled: 0 })
    expect(tracker.update([item('old-active', { status: 'cancelled' }), item('new')], 1))
      .toMatchObject({ fileName: 'new.glb', total: 1, cancelled: 0 })
  })

  it('allows new files and new attempts immediately in a new generation', () => {
    const tracker = createModelLoadingProgressTracker()
    const old = item('a', { status: 'loading' })
    tracker.update([old], 0)
    expect(tracker.update([old, item('b')], 1))
      .toMatchObject({ fileName: 'b.glb', total: 1, settled: 0 })
    expect(tracker.update([item('a', { attempt: 1 }), item('b')], 1))
      .toMatchObject({ total: 2, settled: 0 })
  })

  it('does not suppress the initial snapshot or files first observed after an idle reset', () => {
    const tracker = createModelLoadingProgressTracker()
    expect(tracker.update([item('initial', { status: 'loading' })], 8))
      .toMatchObject({ fileName: 'initial.glb', total: 1 })
    expect(tracker.update([], 8)).toBeNull()
    expect(tracker.update([item('new')], 9)).toMatchObject({ fileName: 'new.glb', total: 1 })
    expect(tracker.update([], 10)).toBeNull()
    expect(tracker.update([item('another')], 10)).toMatchObject({ fileName: 'another.glb', total: 1 })
  })

  it('keeps suppression across repeated resets but releases identities after they exit', () => {
    const tracker = createModelLoadingProgressTracker()
    const old = item('old', { status: 'loading' })
    tracker.update([old], 0)
    expect(tracker.update([old], 1)).toBeNull()
    expect(tracker.update([old], 2)).toBeNull()
    expect(tracker.update([], 2)).toBeNull()
    expect(tracker.update([old], 2)).toMatchObject({ total: 1, settled: 0 })
  })
})
