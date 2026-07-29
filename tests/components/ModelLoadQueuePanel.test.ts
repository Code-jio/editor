import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ModelLoadQueuePanel from '@/components/editor/ModelLoadQueuePanel.vue'
import type {
  BatchId,
  LoadQueueItemDto,
  QueueItemId,
  ResourceBundleId,
} from '@/types/editor'

function queueItem(
  id: string,
  stableOrder: number,
  overrides: Partial<LoadQueueItemDto> = {},
): LoadQueueItemDto {
  return {
    queueItemId: id as QueueItemId,
    batchId: 'batch-1' as BatchId,
    bundleId: 'bundle-1' as ResourceBundleId,
    mainFileName: `${id}.glb`,
    mainFileSize: 1024,
    format: 'glb',
    stableOrder,
    attempt: 1,
    status: 'queued',
    phase: 'waiting',
    progress: 0,
    warnings: [],
    error: null,
    ...overrides,
  }
}

describe('ModelLoadQueuePanel', () => {
  it('renders stable order, truthful progress, and legal queue actions', async () => {
    const failed = queueItem('failed', 2, {
      status: 'failed',
      phase: 'finished',
      progress: null,
      error: {
        code: 'MISSING_DEPENDENCY',
        severity: 'blocking',
        userMessage: '缺少 mesh.bin',
        recoverable: true,
        resourcePath: 'assets/mesh.bin',
        scope: {
          kind: 'queue-item',
          queueItemId: 'failed' as QueueItemId,
        },
      },
    })
    const loading = queueItem('loading', 1, {
      status: 'loading',
      phase: 'parsing',
      progress: null,
    })
    const succeeded = queueItem('done', 3, {
      status: 'succeeded',
      phase: 'finished',
      progress: 1,
    })
    const wrapper = mount(ModelLoadQueuePanel, {
      props: {
        items: [failed, succeeded, loading],
        open: true,
      },
    })
    const rows = wrapper.findAll('[data-queue-item]')

    expect(rows.map((row) => row.attributes('data-queue-item'))).toEqual([
      'loading',
      'failed',
      'done',
    ])
    const loadingProgress = rows[0]!.get('[role="progressbar"]')
    expect(loadingProgress.attributes('aria-valuenow')).toBeUndefined()

    expect(rows[1]!.get('details').text()).toContain('assets/mesh.bin')
    expect(rows[1]!.find('button[name="retry"]').exists()).toBe(true)
    expect(rows[1]!.find('button[name="remove"]').exists()).toBe(true)
    expect(rows[2]!.find('button[name="retry"]').exists()).toBe(false)
    expect(rows[2]!.find('button[name="remove"]').exists()).toBe(false)

    await rows[1]!.get('button[name="retry"]').trigger('click')
    await rows[1]!.get('button[name="remove"]').trigger('click')

    expect(wrapper.emitted('retry')).toEqual([[failed.queueItemId]])
    expect(wrapper.emitted('remove')).toEqual([[failed.queueItemId]])
  })

  it('keeps the collapsed queue summary accessible and disables actions globally', async () => {
    const failed = queueItem('failed', 1, { status: 'failed' })
    const wrapper = mount(ModelLoadQueuePanel, {
      props: {
        items: [failed],
        open: false,
        actionsDisabled: true,
      },
    })

    expect(wrapper.get('button[name="toggle-queue"]').attributes(
      'aria-expanded',
    )).toBe('false')
    expect(wrapper.find('[data-queue-item]').exists()).toBe(false)

    await wrapper.get('button[name="toggle-queue"]').trigger('click')
    expect(wrapper.emitted('toggle')).toHaveLength(1)

    await wrapper.setProps({ open: true })
    expect(
      wrapper.get('button[name="retry"]').attributes('disabled'),
    ).toBeDefined()
  })
})
