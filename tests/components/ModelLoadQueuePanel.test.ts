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
  it('hides a closed empty or completed queue and keeps its history available when opened', async () => {
    const wrapper = mount(ModelLoadQueuePanel, { props: { items: [], open: false } })
    expect(wrapper.find('section').exists()).toBe(false)
    await wrapper.setProps({
      items: [queueItem('done', 0, { status: 'succeeded', phase: 'finished' })],
    })
    expect(wrapper.find('section').exists()).toBe(false)
    await wrapper.setProps({ open: true })
    expect(wrapper.get('[data-queue-item="done"]').text()).toContain('已加载')
    await wrapper.setProps({ items: [] })
    expect(wrapper.text()).toContain('暂无加载任务')
  })

  it('retains a collapsed entry for active work and successful imports with warnings', async () => {
    const wrapper = mount(ModelLoadQueuePanel, {
      props: { items: [queueItem('active', 0)], open: false },
    })
    expect(wrapper.get('button[name="toggle-queue"]').text()).toContain('1 项处理中')
    await wrapper.setProps({
      items: [queueItem('warning', 0, {
        status: 'succeeded', phase: 'finished',
        warnings: [{ code: 'TEST_WARNING', message: '模型含未支持的属性' }],
      })],
    })
    expect(wrapper.get('.is-warning').text()).toBe('1 项有警告')
    await wrapper.get('button[name="toggle-queue"]').trigger('click')
    expect(wrapper.emitted('toggle')).toHaveLength(1)
    await wrapper.setProps({ open: true })
    expect(wrapper.get('details').text()).toContain('模型含未支持的属性')
  })

  function missingItem(): LoadQueueItemDto {
    return queueItem('missing', 0, {
      status: 'failed',
      error: {
        code: 'MISSING_DEPENDENCY',
        severity: 'blocking',
        userMessage: 'A required dependency is missing.',
        resourcePath: 'textures/checker.png',
        recoverable: true,
        scope: { kind: 'queue-item', queueItemId: 'missing' as QueueItemId },
      },
    })
  }

  it('explains the missing path and explicitly selects dependencies for this task', async () => {
    const item = missingItem()
    const wrapper = mount(ModelLoadQueuePanel, {
      props: { items: [item], open: true },
    })
    expect(wrapper.text()).toContain('textures/checker.png')
    expect(wrapper.text()).toContain('仅用于当前任务')
    expect(wrapper.get('details').attributes('open')).toBeDefined()
    await wrapper.get('button[name="supplement-dependencies"]').trigger('click')
    const input = wrapper.get<HTMLInputElement>('input[type="file"]')
    const texture = new File(['texture'], 'checker.png')
    Object.defineProperty(input.element, 'files', { configurable: true, value: [texture] })
    await input.trigger('change')
    expect(wrapper.emitted('retry')).toEqual([[item.queueItemId, [texture]]])
    expect(input.element.value).toBe('')
  })

  it('ignores cancelled, cleared, superseded, and busy picker responses', async () => {
    const item = missingItem()
    const wrapper = mount(ModelLoadQueuePanel, {
      props: { items: [item], open: true },
    })
    const input = wrapper.get<HTMLInputElement>('input[type="file"]')
    const choose = async () => {
      await wrapper.get('button[name="supplement-dependencies"]').trigger('click')
      Object.defineProperty(input.element, 'files', {
        configurable: true, value: [new File(['mesh'], 'mesh.bin')],
      })
    }
    await choose()
    await input.trigger('cancel')
    await input.trigger('change')
    expect(wrapper.emitted('retry')).toBeUndefined()
    await choose()
    await wrapper.setProps({ items: [] })
    await input.trigger('change')
    expect(wrapper.emitted('retry')).toBeUndefined()
    await wrapper.setProps({ items: [item] })
    await choose()
    await wrapper.setProps({ items: [{ ...item, attempt: item.attempt + 1 }] })
    await input.trigger('change')
    expect(wrapper.emitted('retry')).toBeUndefined()
    await choose()
    await wrapper.setProps({ actionsDisabled: true })
    await input.trigger('change')
    expect(wrapper.emitted('retry')).toBeUndefined()
  })

  it('offers supplements only for missing local dependencies', () => {
    const item = missingItem()
    const wrapper = mount(ModelLoadQueuePanel, {
      props: {
        items: [{ ...item, error: { ...item.error!, code: 'REMOTE_DEPENDENCY_BLOCKED' } }],
        open: true,
      },
    })
    expect(wrapper.find('button[name="supplement-dependencies"]').exists()).toBe(false)
  })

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
