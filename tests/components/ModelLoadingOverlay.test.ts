import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ModelLoadingOverlay from '@/components/editor/ModelLoadingOverlay.vue'
import type { ModelLoadingProgress } from '@/editor/modelLoadingProgress'

const progress: ModelLoadingProgress = {
  fileName: 'scan.las', phase: 'reading', phaseProgress: null,
  total: 1, settled: 0, succeeded: 0, failed: 0, cancelled: 0,
}

describe('ModelLoadingOverlay', () => {
  it('announces an unknown stage without inventing a percentage', () => {
    const wrapper = mount(ModelLoadingOverlay, { props: { progress } })
    const bar = wrapper.get('[role="progressbar"]')
    expect(bar.attributes('aria-valuenow')).toBeUndefined()
    expect(bar.attributes('aria-valuetext')).toBe('读取文件')
    expect(wrapper.get('.model-loading-overlay__file').attributes('title')).toBe('scan.las')
    expect(wrapper.find('.model-loading-overlay__count').exists()).toBe(false)
  })

  it('labels decoder progress as parsing only and waits for model commit after parsing reaches 100%', async () => {
    const wrapper = mount(ModelLoadingOverlay, {
      props: { progress: { ...progress, phase: 'parsing', phaseProgress: 0.42 } },
    })
    expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('42')
    expect(wrapper.get('[role="progressbar"]').attributes('aria-valuetext')).toBe('解析进度约 42%')
    await wrapper.setProps({ progress: { ...progress, phase: 'parsing', phaseProgress: 1 } })
    expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBeUndefined()
    expect(wrapper.get('[role="status"]').text()).toBe('整理模型')
    await wrapper.setProps({ progress: { ...progress, phase: 'committing' } })
    expect(wrapper.get('[role="status"]').text()).toBe('加入场景')
  })

  it('counts failures and cancellations as processed rather than loaded', () => {
    const wrapper = mount(ModelLoadingOverlay, {
      props: { progress: { ...progress, total: 4, settled: 3, succeeded: 1, failed: 1, cancelled: 1 } },
    })
    expect(wrapper.get('.model-loading-overlay__count').text()).toBe('已处理 3 / 4')
    expect(wrapper.text()).toContain('1 个失败')
    expect(wrapper.text()).not.toContain('已加载')
  })
})
