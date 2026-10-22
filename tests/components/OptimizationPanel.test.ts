import { mount, type VueWrapper } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import OptimizationPanel from '@/components/editor/OptimizationPanel.vue'
import { optimizationDefaults } from '@/types/optimization'
import type { OptimizationResult, OptimizationState } from '@/types/optimization'

function state(patch: Partial<OptimizationState> = {}): OptimizationState {
  return {
    status: 'idle', stage: '', error: null, modelName: 'housing.glb',
    eligible: true, unavailableReason: null, ktx2Available: true,
    baselineBytes: null, baselineRevision: null, result: null,
    view: 'original', display: 'material', autoPreview: true, applied: false,
    ...patch,
  }
}

function result(): OptimizationResult {
  return {
    byteLength: 512, sha256: 'result-hash', identity: {}, warnings: [],
    before: { vertices: 1000, triangles: 800, points: 20, lines: 10, materials: 2, textures: 1, textureBytes: 400 },
    after: { vertices: 500, triangles: 400, points: 20, lines: 10, materials: 2, textures: 1, textureBytes: 200 },
  }
}

function button(wrapper: VueWrapper, label: string) {
  const found = wrapper.findAll('button').find((candidate) => candidate.text() === label)
  if (!found) throw new Error(`Missing button: ${label}`)
  return found
}

function mountPanel(patch: Partial<OptimizationState> = {}) {
  return mount(OptimizationPanel, {
    props: { state: state(patch), parameters: { ...optimizationDefaults } },
  })
}

describe('OptimizationPanel', () => {
  it('limits initial actions to eligible models and keeps advanced parameters folded', async () => {
    const wrapper = mountPanel({ eligible: false, modelName: '', unavailableReason: '目前仅支持 GLB / glTF。' })

    expect(wrapper.text()).toContain('目前仅支持 GLB / glTF。')
    expect(button(wrapper, '开始优化').attributes('disabled')).toBeDefined()
    expect(wrapper.find('fieldset').exists()).toBe(false)
    expect(wrapper.find('[aria-label="优化前后统计"]').exists()).toBe(false)

    await wrapper.setProps({ state: state() })
    expect(wrapper.get<HTMLDetailsElement>('.optimization-panel__advanced').element.open).toBe(false)
    await button(wrapper, '开始优化').trigger('click')
    await wrapper.get('[aria-label="检查优化服务"]').trigger('click')
    expect(wrapper.emitted('start')).toHaveLength(1)
    expect(wrapper.emitted('refresh-service')).toHaveLength(1)
    wrapper.unmount()
  })

  it('emits parameter patches without changing the supplied baseline parameters', async () => {
    const parameters = Object.freeze({ ...optimizationDefaults })
    const wrapper = mount(OptimizationPanel, { props: { state: state(), parameters } })

    await wrapper.get('[data-testid="optimization-ratio"]').setValue(35)
    await wrapper.get('input[type="checkbox"]').setValue(false)
    await wrapper.get('[aria-label="Draco 位置精度"]').setValue(18)
    await wrapper.get('[aria-label="焊接容差"]').setValue(0.02)
    expect(wrapper.emitted('parameters-change')).toEqual([
      [{ simplifyRatio: 0.35 }], [{ dracoEnabled: false }], [{ dracoPositionBits: 18 }], [{ weldTolerance: 0.02 }],
    ])
    expect(parameters).toEqual(optimizationDefaults)

    await wrapper.get('[aria-label="简化误差"]').setValue('')
    expect(wrapper.emitted('parameters-change')).toHaveLength(4)
    await wrapper.get('[aria-label="简化误差"]').setValue(8)
    expect(wrapper.emitted('parameters-change')?.at(-1)).toEqual([{ simplifyError: 1 }])
    wrapper.unmount()
  })

  it('disables unavailable KTX2 and presents the encoding quality contract for both modes', async () => {
    const wrapper = mountPanel({ ktx2Available: false })
    expect(wrapper.get('option[value="ktx2"]').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('KTX2 编码器未就绪')
    await wrapper.get('[aria-label="纹理格式"]').setValue('ktx2')
    expect(wrapper.emitted('parameters-change')).toBeUndefined()

    await wrapper.setProps({ state: state(), parameters: { ...optimizationDefaults, textureFormat: 'ktx2' } })
    expect(wrapper.find('option[value="ktx2"]').attributes('disabled')).toBeUndefined()
    const quality = wrapper.findAll('input[type="range"]').at(-1)
    expect(quality?.attributes('max')).toBe('255')
    await quality?.setValue(196)
    await wrapper.get('[aria-label="KTX2 模式"]').setValue('etc1s')
    await wrapper.get('[aria-label="纹理最大尺寸"]').setValue(1024)
    expect(wrapper.emitted('parameters-change')).toEqual([
      [{ ktx2Quality: 196 }], [{ ktx2Mode: 'etc1s' }], [{ textureMaxSize: 1024 }],
    ])

    await wrapper.setProps({ parameters: { ...optimizationDefaults, textureFormat: 'webp' } })
    expect(wrapper.findAll('input[type="range"]').at(-1)?.attributes('max')).toBe('100')
    expect(wrapper.find('[aria-label="KTX2 模式"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('shows actual artifact size and geometry statistics with independent preview actions', async () => {
    const wrapper = mountPanel({ status: 'ready', baselineBytes: 1024, baselineRevision: 3, result: result() })
    const comparison = wrapper.get('[aria-label="优化前后统计"]')
    expect(comparison.text()).toContain('1.0 KB')
    expect(comparison.text()).toContain('512 B')
    expect(comparison.text()).toContain('-50.0%')
    expect(comparison.findAll('tbody tr').map((row) => row.findAll('td').map((cell) => cell.text()))).toEqual([
      ['1,000', '500'], ['800', '400'], ['20', '20'], ['10', '10'], ['2', '2'], ['1', '1'], ['400 B', '200 B'],
    ])
    await button(wrapper, '对比').trigger('click')
    await button(wrapper, '线框').trigger('click')
    await button(wrapper, '顶点').trigger('click')
    await button(wrapper, '应用到模型').trigger('click')
    await button(wrapper, '下载 GLB').trigger('click')
    await button(wrapper, '结束预览').trigger('click')
    expect(wrapper.emitted('view-change')).toEqual([['split']])
    expect(wrapper.emitted('display-change')).toEqual([['wireframe'], ['vertices']])
    expect(wrapper.emitted('apply')).toHaveLength(1)
    expect(wrapper.emitted('download')).toHaveLength(1)
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  it('requires rebuilding a stale baseline and makes its old result impossible to apply or download', async () => {
    const wrapper = mountPanel({ status: 'stale', baselineBytes: 1024, baselineRevision: 3, result: result() })
    expect(wrapper.text()).toContain('模型已修改，请重建基线。')
    expect(wrapper.findAll('button').some((candidate) => candidate.text() === '应用到模型')).toBe(false)
    expect(button(wrapper, '下载 GLB').attributes('disabled')).toBeDefined()
    expect(button(wrapper, '对比').attributes('disabled')).toBeDefined()
    expect(wrapper.get('fieldset').attributes('disabled')).toBeDefined()
    await button(wrapper, '下载 GLB').trigger('click')
    expect(wrapper.emitted('download')).toBeUndefined()
    await button(wrapper, '重建基线').trigger('click')
    expect(wrapper.emitted('start')).toHaveLength(1)
    wrapper.unmount()
  })

  it('keeps the exact artifact downloadable after applying while disabling duplicate apply and comparisons', async () => {
    const wrapper = mountPanel({ status: 'ready', applied: true, baselineBytes: 1024, baselineRevision: 3, result: result() })
    expect(button(wrapper, '已应用').attributes('disabled')).toBeDefined()
    for (const label of ['原始', '优化后', '对比', '材质', '线框', '顶点']) expect(button(wrapper, label).attributes('disabled')).toBeDefined()
    await button(wrapper, '已应用').trigger('click')
    expect(wrapper.emitted('apply')).toBeUndefined()
    await button(wrapper, '下载 GLB').trigger('click')
    expect(wrapper.emitted('download')).toHaveLength(1)
    wrapper.unmount()
  })

  it('keeps parameters and cancellation available during background optimization, then exposes retry errors', async () => {
    const wrapper = mountPanel({ status: 'running', baselineRevision: 3, stage: 'encoding' })
    expect(wrapper.get('[role="status"]').text()).toBe('编码 GLB')
    expect(wrapper.get('fieldset').attributes('disabled')).toBeUndefined()
    expect(button(wrapper, '正在处理…').attributes('disabled')).toBeDefined()
    expect(button(wrapper, '优化后').attributes('disabled')).toBeDefined()
    expect(button(wrapper, '线框').attributes('disabled')).toBeDefined()
    await button(wrapper, '取消预览').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)

    await wrapper.setProps({ state: state({ status: 'error', error: '无法连接本机优化服务。' }) })
    expect(wrapper.get('[role="alert"]').text()).toBe('无法连接本机优化服务。')
    await button(wrapper, '重试预览').trigger('click')
    expect(wrapper.emitted('start')).toHaveLength(1)
    wrapper.unmount()
  })
})
