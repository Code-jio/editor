import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ModelStatusBar from '@/components/editor/ModelStatusBar.vue'
import type {
  BatchId,
  LoadQueueItemDto,
  QueueItemId,
  ResourceBundleId,
} from '@/types/editor'

function loadingItem(): LoadQueueItemDto {
  return {
    queueItemId: 'queue-1' as QueueItemId,
    batchId: 'batch-1' as BatchId,
    bundleId: 'bundle-1' as ResourceBundleId,
    mainFileName: 'assembly.glb',
    mainFileSize: 1024,
    format: 'glb',
    stableOrder: 0,
    attempt: 1,
    status: 'loading',
    phase: 'parsing',
    progress: null,
    warnings: [],
    error: null,
  }
}

describe('ModelStatusBar', () => {
  it('reports aggregate scene metrics and truthful queue/export states', async () => {
    const wrapper = mount(ModelStatusBar, {
      props: {
        modelCount: 2,
        totalBytes: 1_572_864,
        statistics: {
          nodeCount: 12_345,
          meshCount: 8,
          triangleCount: 500_000,
          pointCount: 125_000,
          materialCount: 9,
          textureCount: 4,
          animationCount: 2,
        },
        queueItems: [loadingItem()],
        queuePhase: 'running',
        workspacePhase: 'ready',
      },
    })

    expect(wrapper.text()).toContain('处理中 · 1 项')
    expect(wrapper.text()).toContain('1.5 MB')
    expect(wrapper.text()).toContain('12,345')
    expect(wrapper.text()).toContain('500,000')
    expect(wrapper.text()).toContain('125,000')
    expect(wrapper.get('.model-status-bar__primary-metrics').text()).toContain('点')
    expect(wrapper.text()).not.toContain('本地处理')

    await wrapper.setProps({ workspacePhase: 'exporting' })
    expect(wrapper.text()).toContain('正在生成 GLB')

    await wrapper.setProps({
      workspacePhase: 'ready',
      queuePhase: 'idle',
      queueItems: [
        {
          ...loadingItem(),
          status: 'failed',
          phase: 'finished',
        },
      ],
      totalBytes: 512,
    })
    expect(wrapper.text()).toContain('1 项加载失败')
    expect(wrapper.text()).toContain('512 B')

    await wrapper.setProps({
      queueItems: [],
      modelCount: 0,
      totalBytes: 1_073_741_824,
    })
    expect(wrapper.text()).toContain('等待加载模型')
    expect(wrapper.text()).toContain('1.0 GB')
    await wrapper.setProps({ statistics: { ...wrapper.props('statistics'), pointCount: 0 } })
    expect(wrapper.get('.model-status-bar__primary-metrics').text()).not.toContain('点')
  })

  it('keeps idle chrome quiet and reveals complete statistics on demand', async () => {
    const wrapper = mount(ModelStatusBar, {
      attachTo: document.body,
      props: {
        modelCount: 1,
        totalBytes: 2048,
        statistics: {
          nodeCount: 12, meshCount: 2, triangleCount: 0, pointCount: 500,
          materialCount: 3, textureCount: 4, animationCount: 5,
        },
        queueItems: [], queuePhase: 'idle', workspacePhase: 'ready',
      },
    })

    try {
      expect(wrapper.get('.model-status-bar__state').isVisible()).toBe(false)
      expect(wrapper.text()).not.toContain('工作区就绪')
      const primary = wrapper.get('.model-status-bar__primary-metrics')
      expect(primary.findAll('dt').map((item) => item.text())).toEqual(['点'])
      const details = wrapper.get<HTMLDetailsElement>('details')
      const summary = wrapper.get<HTMLElement>('summary')
      expect(details.element.open).toBe(false)
      expect(summary.text()).toBe('统计')
      summary.element.click()
      expect(details.element.open).toBe(true)
      const statistics = wrapper.get('[aria-label="场景统计"]')
      expect(statistics.findAll('dt').map((item) => item.text())).toEqual([
        '模型', '文件', '节点', '网格', '三角面', '点', '材质', '纹理', '动画',
      ])
      expect(statistics.findAll('dd').map((item) => item.text())).toEqual([
        '1', '2.0 KB', '12', '2', '0', '500', '3', '4', '5',
      ])
      await summary.trigger('keydown', { key: 'Escape' })
      expect(details.element.open).toBe(false)
      expect(document.activeElement).toBe(summary.element)
    } finally {
      wrapper.unmount()
    }
  })
})
