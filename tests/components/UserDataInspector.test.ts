import { createPinia, setActivePinia } from 'pinia'
import { mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import UserDataFormEditor from '@/components/editor/UserDataFormEditor.vue'
import UserDataInspector from '@/components/editor/UserDataInspector.vue'
import UserDataJsonEditor from '@/components/editor/UserDataJsonEditor.vue'
import { useEditorStore } from '@/stores/editorStore'
import type {
  ModelSummaryDto,
  SelectedObjectDto,
  UserDataDraftWriteStamp,
} from '@/types/editor'
import type { JsonObject } from '@/types/json'

const selection: SelectedObjectDto = {
  uuid: 'object-1' as SelectedObjectDto['uuid'],
  modelId: 'model-1' as SelectedObjectDto['modelId'],
  name: 'Housing',
  objectType: 'Mesh',
  hierarchyPath: 'machine.glb / Housing',
}

const baseline: JsonObject = {
  label: 'Housing',
  count: 2,
  enabled: true,
}

function modelSummary(): ModelSummaryDto {
  return {
    modelId: selection.modelId,
    sourceName: 'machine.glb',
    byteLength: 1_024,
    format: 'glb',
    displayName: 'machine.glb',
    rootUuid: selection.uuid,
    statistics: {
      nodeCount: 1,
      meshCount: 1,
      triangleCount: 12,
      pointCount: 0,
      materialCount: 1,
      textureCount: 0,
      animationCount: 0,
    },
    warningCount: 0,
    contentRevision: 0,
    exportedRevision: 0,
    isDirty: false,
  }
}

function mountInspector(
  overrides: Partial<InstanceType<typeof UserDataInspector>['$props']> = {},
): VueWrapper {
  return mount(UserDataInspector, {
    attachTo: document.body,
    props: {
      selection,
      isVirtualRoot: false,
      draft: baseline,
      baseline,
      jsonText: JSON.stringify(baseline, null, 2),
      mode: 'form',
      dirty: false,
      validationIssues: [],
      applying: false,
      draftRevision: 1,
      ...overrides,
    },
  })
}

function rowByKey(wrapper: VueWrapper, key: string): DOMWrapper<Element> {
  const row = wrapper
    .findAll('[data-testid="field-row"]')
    .find(
      (candidate) =>
        (
          candidate.find('[data-testid="field-key"]').element as
            | HTMLInputElement
            | undefined
        )?.value === key,
    )
  if (row === undefined) {
    throw new Error(`Missing field row: ${key}`)
  }
  return row
}

function rowById(wrapper: VueWrapper, id: string): DOMWrapper<Element> {
  const row = wrapper
    .findAll('[data-testid="field-row"]')
    .find((candidate) => candidate.attributes('data-field-id') === id)
  if (row === undefined) {
    throw new Error(`Missing field row ID: ${id}`)
  }
  return row
}

function fieldId(row: DOMWrapper<Element>): string {
  const id = row.attributes('data-field-id')
  if (id === undefined) {
    throw new Error('Field row is missing its stable ID')
  }
  return id
}

function latestDraft(wrapper: VueWrapper): JsonObject {
  const events = wrapper.emitted('update:draft')
  const draft = events?.at(-1)?.[0]
  if (draft === undefined) {
    throw new Error('Expected an update:draft event')
  }
  return draft as JsonObject
}

describe('UserDataInspector', () => {
  it('shows source units, import scale and live whole-model dimensions only inside details', async () => {
    const modelDetails = {
      sourceName: 'housing.stl',
      units: {
        sourceUnit: 'mm',
        metersPerUnit: 0.001,
        origin: 'user',
        workspaceUnit: 'm',
      },
      dimensions: [2, 1, 0.5],
    } as const
    const wrapper = mountInspector({ modelDetails })

    expect(wrapper.find('[data-testid="model-source-unit"]').exists()).toBe(false)
    await wrapper.get('button[aria-label="对象详情"]').trigger('click')
    expect(wrapper.get('.object-details').text()).toContain('housing.stl')
    expect(wrapper.get('[data-testid="model-source-unit"]').text()).toBe('毫米 (mm) · 手动指定')
    expect(wrapper.get('[data-testid="model-import-scale"]').text()).toBe('× 0.001 → 米')
    expect(wrapper.get('[data-testid="model-dimensions"]').text()).toBe('2 × 1 × 0.5 m')
    await wrapper.setProps({
      modelDetails: { ...modelDetails, dimensions: [4, 2, 1] },
    })
    expect(wrapper.get('[data-testid="model-dimensions"]').text()).toBe('4 × 2 × 1 m')
    expect(wrapper.emitted('update:draft')).toBeUndefined()
    wrapper.unmount()
  })

  it('does not present absent geometry or unknown source units as measured zero dimensions', async () => {
    const wrapper = mountInspector({
      modelDetails: { sourceName: 'empty.obj', dimensions: null },
    })
    await wrapper.get('button[aria-label="对象详情"]').trigger('click')
    expect(wrapper.get('[data-testid="model-source-unit"]').text()).toBe('未记录')
    expect(wrapper.find('[data-testid="model-import-scale"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="model-dimensions"]').text()).toBe('暂无可测量几何体')
    wrapper.unmount()
  })

  it('explains decoder-normalized CAD units without asserting the original file unit', async () => {
    const wrapper = mountInspector({
      modelDetails: {
        sourceName: 'housing.step',
        dimensions: [2, 1, 0.5],
        units: {
          sourceUnit: 'file',
          metersPerUnit: 1,
          origin: 'file',
          workspaceUnit: 'm',
          note: '几何已由解码器按文件单位换算为米',
        },
      },
    })
    await wrapper.get('button[aria-label="对象详情"]').trigger('click')
    expect(wrapper.get('[data-testid="model-source-unit"]').text()).toContain('文件声明（已换算）')
    expect(wrapper.get('.object-details').text()).toContain('几何已由解码器按文件单位换算为米')
    wrapper.unmount()
  })

  it('reveals object details on demand and closes them on Escape or a new selection', async () => {
    const wrapper = mountInspector({
      selection: { ...selection, objectType: 'Points' },
    })
    const toggle = wrapper.get('button[aria-label="对象详情"]')

    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('.object-details').exists()).toBe(false)
    expect(wrapper.find('.action-status').exists()).toBe(false)
    ;(toggle.element as HTMLButtonElement).focus()
    await toggle.trigger('click')

    const details = wrapper.get('.object-details')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(toggle.attributes('aria-controls')).toBe(details.attributes('id'))
    expect(details.text()).toContain(selection.hierarchyPath)
    expect(details.text()).toContain('逐点数据')

    await toggle.trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('.object-details').exists()).toBe(false)
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(toggle.element)

    await toggle.trigger('click')
    await wrapper.setProps({
      selection: {
        ...selection,
        uuid: 'object-2' as SelectedObjectDto['uuid'],
        hierarchyPath: 'machine.glb / Other object',
      },
    })
    expect(wrapper.find('.object-details').exists()).toBe(false)
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(wrapper.emitted('update:draft')).toBeUndefined()
  })

  it('shows pending edits and validation at the actions while keeping details collapsed', async () => {
    const wrapper = mountInspector({ mode: 'json' })
    const editor = wrapper.get('[data-testid="json-editor"]')
    expect(wrapper.find('.action-status').exists()).toBe(false)

    await editor.setValue('{"label":"Changed"}')
    expect(wrapper.findAll('.action-status')).toHaveLength(1)
    expect(wrapper.get('[data-testid="apply"]').attributes('disabled')).toBeUndefined()

    await editor.setValue('{')
    expect(wrapper.findAll('.action-status')).toHaveLength(1)
    expect(wrapper.get('[data-testid="apply"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    expect(wrapper.find('.object-details').exists()).toBe(false)

    await wrapper.get('[data-testid="cancel"]').trigger('click')
    expect(wrapper.emitted('cancel')).toHaveLength(1)
    expect(wrapper.find('.action-status').exists()).toBe(false)
  })

  it('edits scalars with typed controls and arrays or objects with local JSON', async () => {
    const draft: JsonObject = {
      title: 'Motor',
      count: 4,
      enabled: true,
      empty: null,
      tags: ['primary'],
      limits: { low: 1, high: 4 },
    }
    const wrapper = mountInspector({
      draft,
      baseline: draft,
      jsonText: JSON.stringify(draft, null, 2),
    })

    await rowByKey(wrapper, 'title')
      .find('[data-testid="scalar-string"]')
      .setValue('Servo')
    expect(latestDraft(wrapper).title).toBe('Servo')

    const numberInput = rowByKey(wrapper, 'count').find(
      '[data-testid="scalar-number"]',
    )
    await numberInput.setValue('-0')
    expect(Object.is(latestDraft(wrapper).count, 0)).toBe(true)
    expect(Object.is(latestDraft(wrapper).count, -0)).toBe(false)

    await rowByKey(wrapper, 'enabled')
      .find('[data-testid="scalar-boolean"]')
      .setValue(false)
    expect(latestDraft(wrapper).enabled).toBe(false)
    expect(
      rowByKey(wrapper, 'empty').find('[data-testid="scalar-null"]').text(),
    ).toBe('null')

    await rowByKey(wrapper, 'tags')
      .find('[data-testid="local-json"]')
      .setValue('["primary", "backup"]')
    expect(latestDraft(wrapper).tags).toEqual(['primary', 'backup'])

    await rowByKey(wrapper, 'limits')
      .find('[data-testid="local-json"]')
      .setValue('{"low": 2, "high": 8}')
    expect(latestDraft(wrapper).limits).toEqual({ low: 2, high: 8 })
  })

  it('keeps stable row IDs through add, rename, validation, delete, and parent acknowledgement', async () => {
    const draft = { first: 'a', second: 'b' }
    const wrapper = mountInspector({
      draft,
      baseline: draft,
      jsonText: JSON.stringify(draft, null, 2),
    })
    const firstId = fieldId(rowByKey(wrapper, 'first'))
    const secondId = fieldId(rowByKey(wrapper, 'second'))

    await wrapper.find('[data-testid="add-field"]').trigger('click')
    expect(
      wrapper
        .findAll('[data-testid="field-key"]')
        .map((input) => (input.element as HTMLInputElement).value),
    ).toEqual(['first', 'second', 'field'])

    await rowByKey(wrapper, 'first')
      .find('[data-testid="field-key"]')
      .setValue('primary')
    expect(fieldId(rowByKey(wrapper, 'primary'))).toBe(firstId)

    const updateCount = wrapper.emitted('update:draft')?.length ?? 0
    await rowByKey(wrapper, 'second')
      .find('[data-testid="field-key"]')
      .setValue('primary')
    expect(wrapper.text()).toContain('字段名不能重复')
    expect(wrapper.emitted('update:draft')).toHaveLength(updateCount)

    await rowById(wrapper, secondId)
      .find('[data-testid="field-key"]')
      .setValue('secondary')
    await rowByKey(wrapper, 'field')
      .find('[data-testid="delete-field"]')
      .trigger('click')

    const emitted = latestDraft(wrapper)
    expect(Object.keys(emitted)).toEqual(['primary', 'secondary'])
    await wrapper.setProps({ draft: emitted })
    expect(fieldId(rowByKey(wrapper, 'primary'))).toBe(firstId)
  })

  it('preserves invalid JSON verbatim and blocks apply or mode switching until repaired', async () => {
    const wrapper = mountInspector({
      mode: 'json',
      dirty: true,
      jsonText: '{\n  "safe": 1\n}',
      draft: { safe: 1 },
      baseline: { safe: 1 },
    })
    const textarea = wrapper.find('[data-testid="json-editor"]')
    const invalidText = '{\n  "safe":'

    await textarea.setValue(invalidText)

    expect(
      wrapper.emitted('update:json-text')?.at(-1)?.[0],
    ).toBe(invalidText)
    expect(
      (wrapper.find('[data-testid="json-editor"]').element as HTMLTextAreaElement)
        .value,
    ).toBe(invalidText)
    expect(wrapper.text()).toContain('JSON 格式无效')
    expect(wrapper.find('[data-testid="apply"]').attributes()).toHaveProperty(
      'disabled',
    )

    await wrapper.find('[data-mode="form"]').trigger('click')
    expect(wrapper.emitted('request-mode')).toBeUndefined()
    expect(
      (wrapper.find('[data-testid="json-editor"]').element as HTMLTextAreaElement)
        .value,
    ).toBe(invalidText)

    await textarea.setValue('{"safe": 2}')
    await wrapper.find('[data-mode="form"]').trigger('click')
    expect(wrapper.emitted('request-mode')?.at(-1)).toEqual(['form'])
  })

  it('emits explicit apply and cancel intents without mutating the DTO props', async () => {
    const draft = { value: 'edited' }
    const wrapper = mountInspector({
      draft,
      baseline: { value: 'original' },
      jsonText: JSON.stringify(draft, null, 2),
      dirty: true,
    })

    await wrapper.find('[data-testid="apply"]').trigger('click')
    await wrapper.find('[data-testid="cancel"]').trigger('click')

    expect(wrapper.emitted('apply')).toHaveLength(1)
    expect(wrapper.emitted('cancel')).toHaveLength(1)
    expect(draft).toEqual({ value: 'edited' })
  })

  it('makes every draft control readonly during a conflicting workspace operation', async () => {
    const wrapper = mountInspector({
      dirty: true,
      disabled: true,
    })

    expect(wrapper.get('[data-mode="form"]').attributes()).toHaveProperty(
      'disabled',
    )
    expect(wrapper.get('[data-mode="json"]').attributes()).toHaveProperty(
      'disabled',
    )
    expect(wrapper.get('[data-testid="add-field"]').attributes())
      .toHaveProperty('disabled')
    expect(wrapper.get('[data-testid="apply"]').attributes()).toHaveProperty(
      'disabled',
    )
    expect(wrapper.get('[data-testid="cancel"]').attributes()).toHaveProperty(
      'disabled',
    )

    await wrapper.get('[data-mode="json"]').trigger('click')
    await wrapper.get('[data-testid="apply"]').trigger('click')
    await wrapper.get('[data-testid="cancel"]').trigger('click')
    expect(wrapper.emitted('request-mode')).toBeUndefined()
    expect(wrapper.emitted('apply')).toBeUndefined()
    expect(wrapper.emitted('cancel')).toBeUndefined()
  })

  it('renders virtual-root and empty selections as read-only states', () => {
    const virtualRoot = mountInspector({
      selection: null,
      isVirtualRoot: true,
      draft: null,
      baseline: null,
      jsonText: '',
    })

    expect(virtualRoot.text()).toContain('场景根节点')
    expect(virtualRoot.text()).toContain('只读')
    expect(virtualRoot.find('[data-testid="form-editor"]').exists()).toBe(false)
    expect(virtualRoot.find('[data-testid="json-editor"]').exists()).toBe(false)
    expect(virtualRoot.find('[data-testid="apply"]').exists()).toBe(false)

    const noSelection = mountInspector({
      selection: null,
      draft: null,
      baseline: null,
      jsonText: '',
    })
    expect(noSelection.text()).toContain('选择一个对象')
  })

  it('explains the reserved gltfExtensions semantics without blocking ordinary metadata edits', () => {
    const draft = {
      gltfExtensions: {
        EXT_editor_note: { enabled: true },
      },
    }
    const wrapper = mountInspector({
      draft,
      baseline: draft,
      jsonText: JSON.stringify(draft, null, 2),
      validationIssues: [
        {
          path: '$.gltfExtensions',
          code: 'GLTF_EXTENSIONS_PRESENT',
          severity: 'warning',
          message: 'Reserved exporter metadata.',
        },
      ],
    })

    const note = wrapper.find('[data-testid="gltf-extensions-note"]')
    expect(note.exists()).toBe(true)
    expect(note.isVisible()).toBe(true)
    expect(wrapper.find('.object-details').exists()).toBe(false)
    expect(note.text()).toContain('不会被写入为 glTF 扩展')
    expect(wrapper.find('[data-testid="form-editor"]').exists()).toBe(true)
  })

  it('uses the codec gate for non-finite numbers, negative zero, and lone surrogates', async () => {
    const wrapper = mountInspector({
      draft: { value: 1 },
      baseline: { value: 1 },
      jsonText: '{"value":1}',
    })
    const number = rowByKey(wrapper, 'value').find(
      '[data-testid="scalar-number"]',
    )
    const updateCount = wrapper.emitted('update:draft')?.length ?? 0

    await number.setValue('Infinity')
    expect(wrapper.text()).toContain('有限数值')
    expect(wrapper.emitted('update:draft') ?? []).toHaveLength(updateCount)

    await number.setValue('NaN')
    expect(wrapper.text()).toContain('有限数值')
    expect(wrapper.emitted('update:draft') ?? []).toHaveLength(updateCount)

    await number.setValue('-0')
    expect(Object.is(latestDraft(wrapper).value, 0)).toBe(true)
    expect(Object.is(latestDraft(wrapper).value, -0)).toBe(false)

    await wrapper.find('[data-mode="json"]').trigger('click')
    await wrapper.setProps({ mode: 'json', jsonText: '{"text":"\\ud800"}' })
    await wrapper.find('[data-testid="json-editor"]').trigger('input')
    const surrogateDraft = latestDraft(wrapper)
    expect((surrogateDraft.text as string).charCodeAt(0)).toBe(0xd800)
  })

  it('blocks prototype-polluting JSON without changing Object.prototype', async () => {
    const wrapper = mountInspector({
      mode: 'json',
      dirty: true,
      draft: {},
      baseline: {},
      jsonText: '{}',
    })
    const before = wrapper.emitted('update:draft')?.length ?? 0

    await wrapper
      .find('[data-testid="json-editor"]')
      .setValue('{"__proto__":{"polluted":true}}')

    expect(wrapper.emitted('update:draft') ?? []).toHaveLength(before)
    expect(wrapper.text()).toContain('__proto__')
    expect(
      (Object.prototype as Record<string, unknown>).polluted,
    ).toBeUndefined()
  })

  it('does not roll back a newer local edit when v-model acknowledgements arrive out of order', async () => {
    const wrapper = mountInspector({
      draft: { name: 'a' },
      baseline: { name: 'a' },
      jsonText: '{"name":"a"}',
    })
    const input = rowByKey(wrapper, 'name').find(
      '[data-testid="scalar-string"]',
    )
    const stableFieldId = fieldId(rowByKey(wrapper, 'name'))

    await input.setValue('b')
    const first = latestDraft(wrapper)
    await input.setValue('c')
    const second = latestDraft(wrapper)

    await wrapper.setProps({ draft: first })
    expect(
      (rowByKey(wrapper, 'name').find(
        '[data-testid="scalar-string"]',
      ).element as HTMLInputElement).value,
    ).toBe('c')

    await wrapper.setProps({ draft: second })
    expect(
      (rowByKey(wrapper, 'name').find(
        '[data-testid="scalar-string"]',
      ).element as HTMLInputElement).value,
    ).toBe('c')
    expect(fieldId(rowByKey(wrapper, 'name'))).toBe(stableFieldId)

    const jsonWrapper = mountInspector({
      mode: 'json',
      draft: { name: 'a' },
      baseline: { name: 'a' },
      jsonText: '{"name":"a"}',
    })
    const textarea = jsonWrapper.find('[data-testid="json-editor"]')
    await textarea.setValue('{"name":"b"}')
    const firstJsonText = jsonWrapper.emitted('update:json-text')?.at(-1)?.[0]
    await textarea.setValue('{"name":"c"}')
    const secondJsonText = jsonWrapper.emitted('update:json-text')?.at(-1)?.[0]

    await jsonWrapper.setProps({ jsonText: firstJsonText as string })
    expect(
      (jsonWrapper.find('[data-testid="json-editor"]')
        .element as HTMLTextAreaElement).value,
    ).toBe('{"name":"c"}')

    await jsonWrapper.setProps({ jsonText: secondJsonText as string })
    expect(
      (jsonWrapper.find('[data-testid="json-editor"]')
        .element as HTMLTextAreaElement).value,
    ).toBe('{"name":"c"}')
  })

  it('keeps the newest form value across reverse acknowledgements, repeated values, and cancel reset', async () => {
    const wrapper = mountInspector({
      draft: { name: 'a' },
      baseline: { name: 'a' },
      jsonText: '{"name":"a"}',
    })

    await rowByKey(wrapper, 'name')
      .find('[data-testid="scalar-string"]')
      .setValue('b')
    const first = latestDraft(wrapper)
    await rowByKey(wrapper, 'name')
      .find('[data-testid="scalar-string"]')
      .setValue('c')
    const second = latestDraft(wrapper)

    await wrapper.setProps({ draft: second })
    await wrapper.setProps({ draft: first })
    expect(
      (rowByKey(wrapper, 'name').find(
        '[data-testid="scalar-string"]',
      ).element as HTMLInputElement).value,
    ).toBe('c')

    await rowByKey(wrapper, 'name')
      .find('[data-testid="scalar-string"]')
      .setValue('b')
    const repeated = latestDraft(wrapper)
    await rowByKey(wrapper, 'name')
      .find('[data-testid="scalar-string"]')
      .setValue('c')
    const staleIntermediate = latestDraft(wrapper)
    await rowByKey(wrapper, 'name')
      .find('[data-testid="scalar-string"]')
      .setValue('b')

    await wrapper.setProps({ draft: staleIntermediate })
    expect(
      (rowByKey(wrapper, 'name').find(
        '[data-testid="scalar-string"]',
      ).element as HTMLInputElement).value,
    ).toBe('b')
    await wrapper.setProps({ draft: repeated })
    expect(
      (rowByKey(wrapper, 'name').find(
        '[data-testid="scalar-string"]',
      ).element as HTMLInputElement).value,
    ).toBe('b')

    await rowByKey(wrapper, 'name')
      .find('[data-testid="scalar-string"]')
      .setValue('pending')
    const cancelledPending = latestDraft(wrapper)
    await wrapper.find('[data-testid="cancel"]').trigger('click')
    expect(
      (rowByKey(wrapper, 'name').find(
        '[data-testid="scalar-string"]',
      ).element as HTMLInputElement).value,
    ).toBe('b')

    await wrapper.setProps({ draft: cancelledPending })
    expect(
      (rowByKey(wrapper, 'name').find(
        '[data-testid="scalar-string"]',
      ).element as HTMLInputElement).value,
    ).toBe('b')

    await wrapper.setProps({
      draft: { name: 'external' },
      baseline: { name: 'external' },
      draftRevision: 2,
    })
    expect(
      (rowByKey(wrapper, 'name').find(
        '[data-testid="scalar-string"]',
      ).element as HTMLInputElement).value,
    ).toBe('external')
  })

  it('keeps the newest JSON text across reverse acknowledgements, repeated values, and cancel reset', async () => {
    const wrapper = mountInspector({
      mode: 'json',
      draft: { name: 'a' },
      baseline: { name: 'a' },
      jsonText: '{"name":"a"}',
    })
    const editorValue = (): string =>
      (
        wrapper.find('[data-testid="json-editor"]')
          .element as HTMLTextAreaElement
      ).value

    await wrapper
      .find('[data-testid="json-editor"]')
      .setValue('{"name":"b"}')
    const first = wrapper.emitted('update:json-text')?.at(-1)?.[0] as string
    await wrapper
      .find('[data-testid="json-editor"]')
      .setValue('{"name":"c"}')
    const second = wrapper.emitted('update:json-text')?.at(-1)?.[0] as string

    await wrapper.setProps({ jsonText: second })
    await wrapper.setProps({ jsonText: first })
    expect(editorValue()).toBe('{"name":"c"}')

    await wrapper
      .find('[data-testid="json-editor"]')
      .setValue('{"name":"b"}')
    const repeated = wrapper.emitted('update:json-text')?.at(-1)?.[0] as string
    await wrapper
      .find('[data-testid="json-editor"]')
      .setValue('{"name":"c"}')
    const staleIntermediate = wrapper
      .emitted('update:json-text')
      ?.at(-1)?.[0] as string
    await wrapper
      .find('[data-testid="json-editor"]')
      .setValue('{"name":"b"}')

    await wrapper.setProps({ jsonText: staleIntermediate })
    expect(editorValue()).toBe('{"name":"b"}')
    await wrapper.setProps({ jsonText: repeated })
    expect(editorValue()).toBe('{"name":"b"}')

    await wrapper
      .find('[data-testid="json-editor"]')
      .setValue('{"name":"pending"}')
    const cancelledPending = wrapper
      .emitted('update:json-text')
      ?.at(-1)?.[0] as string
    await wrapper.find('[data-testid="cancel"]').trigger('click')
    expect(editorValue()).toBe('{"name":"b"}')

    await wrapper.setProps({ jsonText: cancelledPending })
    expect(editorValue()).toBe('{"name":"b"}')

    await wrapper.setProps({
      jsonText: '{"name":"external"}',
      draftRevision: 2,
    })
    expect(editorValue()).toBe('{"name":"external"}')
  })

  it('isolates form draft and JSON text payloads from synchronous parent mutation', async () => {
    const wrapper = mount(UserDataInspector, {
      props: {
        selection,
        isVirtualRoot: false,
        draft: { name: 'a' },
        baseline: { name: 'a' },
        jsonText: '{"name":"a"}',
        mode: 'form',
        dirty: false,
        validationIssues: [],
        applying: false,
        draftRevision: 1,
        'onUpdate:draft': (value: Record<string, unknown>) => {
          value.listenerInjected = true
        },
      },
    })

    await rowByKey(wrapper, 'name')
      .find('[data-testid="scalar-string"]')
      .setValue('b')

    expect(wrapper.emitted('update:json-text')?.at(-1)?.[0]).toBe(
      '{\n  "name": "b"\n}',
    )
    await wrapper.setProps({
      draft: { name: 'b' },
      baseline: { name: 'b' },
      dirty: false,
    })
    expect(wrapper.find('.action-status').exists()).toBe(false)
  })

  it('exposes labeled tabs, fields, errors, and a non-spellchecked JSON editor', async () => {
    const wrapper = mountInspector({
      mode: 'json',
      dirty: true,
      draft: { safe: true },
      baseline: { safe: true },
      jsonText: '{"safe":',
      validationIssues: [],
    })
    const tabs = wrapper.find('[role="tablist"]')
    const jsonTab = wrapper.find('[data-mode="json"]')
    const textarea = wrapper.find('[data-testid="json-editor"]')

    expect(tabs.attributes('aria-label')).toBe('属性编辑方式')
    expect(jsonTab.attributes('role')).toBe('tab')
    expect(jsonTab.attributes('aria-selected')).toBe('true')
    expect(textarea.attributes('aria-label')).toBe('JSON 源代码')
    expect(textarea.attributes('spellcheck')).toBe('false')

    await textarea.trigger('input')
    expect(textarea.attributes('aria-invalid')).toBe('true')
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
  })

  it('accepts an older-looking form value unconditionally when selection identity changes', async () => {
    const wrapper = mountInspector({
      draft: { name: 'a' },
      baseline: { name: 'a' },
      jsonText: '{"name":"a"}',
    })
    const input = rowByKey(wrapper, 'name').find(
      '[data-testid="scalar-string"]',
    )

    await input.setValue('b')
    const firstDraft = latestDraft(wrapper)
    await input.setValue('c')

    await wrapper.setProps({
      selection: {
        ...selection,
        uuid: 'object-2' as SelectedObjectDto['uuid'],
        name: 'Second object',
      },
      draft: firstDraft,
      baseline: firstDraft,
      jsonText: '{"name":"b"}',
      dirty: false,
    })

    expect(
      (rowByKey(wrapper, 'name').find(
        '[data-testid="scalar-string"]',
      ).element as HTMLInputElement).value,
    ).toBe('b')
  })

  it('clears local dirty state only after the parent acknowledges the applied baseline', async () => {
    const wrapper = mountInspector({
      draft: { name: 'a' },
      baseline: { name: 'a' },
      jsonText: '{"name":"a"}',
    })
    const input = rowByKey(wrapper, 'name').find(
      '[data-testid="scalar-string"]',
    )

    await input.setValue('saved')
    const savedDraft = latestDraft(wrapper)
    await wrapper.setProps({
      draft: savedDraft,
      baseline: savedDraft,
      jsonText: '{"name":"saved"}',
      dirty: false,
    })

    expect(wrapper.find('[data-testid="apply"]').attributes()).toHaveProperty(
      'disabled',
    )
    expect(wrapper.find('.action-status').exists()).toBe(false)
  })

  it('rejects an older local form acknowledgement that reaches the Store after a newer edit', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useEditorStore(pinia)
    store.setModels([modelSummary()])
    store.setSelection(selection)
    store.setDraftState({
      baseline: { name: 'a' },
      draft: { name: 'a' },
      jsonText: '{"name":"a"}',
      editorMode: 'form',
      dirty: false,
      validationIssues: [],
    })
    const authorityRevision = store.userDataDraftRevision
    const pendingWrites: Array<{
      draft: JsonObject
      stamp: UserDataDraftWriteStamp
    }> = []
    const wrapper = mount(UserDataInspector, {
      attachTo: document.body,
      props: {
        selection: store.selectedObjectSummary,
        isVirtualRoot: false,
        draft: store.userDataDraft,
        baseline: store.userDataBaseline,
        jsonText: store.userDataJsonText,
        mode: store.userDataEditorMode,
        dirty: store.userDataDraftDirty,
        draftRevision: store.userDataDraftRevision,
        validationIssues: store.validationIssues,
        applying: store.operationFlags.isApplyingDraft,
        'onUpdate:draft': (
          value: JsonObject,
          stamp: UserDataDraftWriteStamp,
        ) => {
          pendingWrites.push({ draft: value, stamp })
        },
      },
    })

    await rowByKey(wrapper, 'name')
      .find('[data-testid="scalar-string"]')
      .setValue('b')
    await rowByKey(wrapper, 'name')
      .find('[data-testid="scalar-string"]')
      .setValue('c')
    expect(pendingWrites).toHaveLength(2)
    expect(pendingWrites.map((write) => write.stamp)).toEqual([
      {
        draftRevision: authorityRevision,
        sequence: 1,
        modelId: selection.modelId,
        objectUuid: selection.uuid,
      },
      {
        draftRevision: authorityRevision,
        sequence: 2,
        modelId: selection.modelId,
        objectUuid: selection.uuid,
      },
    ])
    expect(
      wrapper.emitted('update:json-text')?.at(-1)?.[1],
    ).toEqual(pendingWrites[1]!.stamp)

    const commitWrite = (
      write: (typeof pendingWrites)[number],
    ): boolean =>
      store.setLocalDraftState({
        baseline: { name: 'a' },
        draft: write.draft,
        jsonText: JSON.stringify(write.draft),
        editorMode: 'form',
        dirty: true,
        validationIssues: [],
      }, write.stamp)

    expect(commitWrite(pendingWrites[1]!)).toBe(true)
    await wrapper.setProps({
      draft: store.userDataDraft,
      jsonText: store.userDataJsonText,
      dirty: store.userDataDraftDirty,
      draftRevision: store.userDataDraftRevision,
      validationIssues: store.validationIssues,
    })
    expect(commitWrite(pendingWrites[0]!)).toBe(false)
    await wrapper.setProps({
      draft: store.userDataDraft,
      jsonText: store.userDataJsonText,
      dirty: store.userDataDraftDirty,
      draftRevision: store.userDataDraftRevision,
      validationIssues: store.validationIssues,
    })

    expect(store.userDataDraft).toEqual({ name: 'c' })
    expect(store.userDataDraftRevision).toBe(authorityRevision)
    expect(
      (rowByKey(wrapper, 'name').find(
        '[data-testid="scalar-string"]',
      ).element as HTMLInputElement).value,
    ).toBe('c')
  })

  it('rejects an older local JSON acknowledgement that reaches the Store after a newer edit', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useEditorStore(pinia)
    store.setModels([modelSummary()])
    store.setSelection(selection)
    store.setDraftState({
      baseline: { name: 'a' },
      draft: { name: 'a' },
      jsonText: '{"name":"a"}',
      editorMode: 'json',
      dirty: false,
      validationIssues: [],
    })
    const authorityRevision = store.userDataDraftRevision
    const pendingWrites: Array<{
      jsonText: string
      stamp: UserDataDraftWriteStamp
    }> = []
    const wrapper = mount(UserDataInspector, {
      attachTo: document.body,
      props: {
        selection: store.selectedObjectSummary,
        isVirtualRoot: false,
        draft: store.userDataDraft,
        baseline: store.userDataBaseline,
        jsonText: store.userDataJsonText,
        mode: store.userDataEditorMode,
        dirty: store.userDataDraftDirty,
        draftRevision: store.userDataDraftRevision,
        validationIssues: store.validationIssues,
        applying: store.operationFlags.isApplyingDraft,
        'onUpdate:json-text': (
          jsonText: string,
          stamp: UserDataDraftWriteStamp,
        ) => {
          pendingWrites.push({ jsonText, stamp })
        },
      },
    })
    const editor = wrapper.find('[data-testid="json-editor"]')

    await editor.setValue('{"name":"b"}')
    await editor.setValue('{"name":"c"}')
    expect(pendingWrites).toHaveLength(2)
    expect(pendingWrites.map((write) => write.stamp)).toEqual([
      {
        draftRevision: authorityRevision,
        sequence: 1,
        modelId: selection.modelId,
        objectUuid: selection.uuid,
      },
      {
        draftRevision: authorityRevision,
        sequence: 2,
        modelId: selection.modelId,
        objectUuid: selection.uuid,
      },
    ])
    expect(
      wrapper.emitted('update:draft')?.at(-1)?.[1],
    ).toEqual(pendingWrites[1]!.stamp)

    const commitWrite = (
      write: (typeof pendingWrites)[number],
    ): boolean => {
      const draft = JSON.parse(write.jsonText) as JsonObject
      return store.setLocalDraftState({
        baseline: { name: 'a' },
        draft,
        jsonText: write.jsonText,
        editorMode: 'json',
        dirty: true,
        validationIssues: [],
      }, write.stamp)
    }

    expect(commitWrite(pendingWrites[1]!)).toBe(true)
    await wrapper.setProps({
      draft: store.userDataDraft,
      jsonText: store.userDataJsonText,
      dirty: store.userDataDraftDirty,
      draftRevision: store.userDataDraftRevision,
      validationIssues: store.validationIssues,
    })
    expect(commitWrite(pendingWrites[0]!)).toBe(false)
    await wrapper.setProps({
      draft: store.userDataDraft,
      jsonText: store.userDataJsonText,
      dirty: store.userDataDraftDirty,
      draftRevision: store.userDataDraftRevision,
      validationIssues: store.validationIssues,
    })

    expect(store.userDataDraft).toEqual({ name: 'c' })
    expect(store.userDataJsonText).toBe('{"name":"c"}')
    expect(store.userDataDraftRevision).toBe(authorityRevision)
    expect(
      (wrapper.find('[data-testid="json-editor"]')
        .element as HTMLTextAreaElement).value,
    ).toBe('{"name":"c"}')
  })

  it('accepts higher-revision authority while rejecting lower-revision stale acknowledgements', async () => {
    const wrapper = mountInspector({
      draft: { name: 'a' },
      baseline: { name: 'a' },
      jsonText: '{"name":"a"}',
      draftRevision: 10,
    })
    const input = rowByKey(wrapper, 'name').find(
      '[data-testid="scalar-string"]',
    )

    await input.setValue('b')
    const first = latestDraft(wrapper)
    await input.setValue('c')
    const latest = latestDraft(wrapper)

    await wrapper.setProps({
      draft: first,
      draftRevision: 9,
    })
    expect(
      (rowByKey(wrapper, 'name').find(
        '[data-testid="scalar-string"]',
      ).element as HTMLInputElement).value,
    ).toBe('c')

    await wrapper.setProps({
      draft: latest,
      draftRevision: 11,
    })
    await wrapper.setProps({
      draft: first,
      baseline: first,
      jsonText: '{"name":"b"}',
      dirty: false,
      draftRevision: 12,
    })
    expect(
      (rowByKey(wrapper, 'name').find(
        '[data-testid="scalar-string"]',
      ).element as HTMLInputElement).value,
    ).toBe('b')
    expect(wrapper.find('.action-status').exists()).toBe(false)

    const jsonWrapper = mountInspector({
      mode: 'json',
      draft: { name: 'a' },
      baseline: { name: 'a' },
      jsonText: '{"name":"a"}',
      draftRevision: 20,
    })
    const textarea = jsonWrapper.find('[data-testid="json-editor"]')

    await textarea.setValue('{"name":"b"}')
    const firstText = jsonWrapper.emitted('update:json-text')?.at(-1)?.[0]
    await textarea.setValue('{"name":"c"}')
    const latestText = jsonWrapper.emitted('update:json-text')?.at(-1)?.[0]

    await jsonWrapper.setProps({
      jsonText: firstText as string,
      draftRevision: 19,
    })
    expect(
      (jsonWrapper.find('[data-testid="json-editor"]')
        .element as HTMLTextAreaElement).value,
    ).toBe('{"name":"c"}')

    await jsonWrapper.setProps({
      jsonText: latestText as string,
      draftRevision: 21,
    })
    await jsonWrapper.setProps({
      draft: first,
      baseline: first,
      jsonText: firstText as string,
      dirty: false,
      draftRevision: 22,
    })
    expect(
      (jsonWrapper.find('[data-testid="json-editor"]')
        .element as HTMLTextAreaElement).value,
    ).toBe('{"name":"b"}')
    expect(jsonWrapper.find('.action-status').exists()).toBe(false)
  })

  it('bounds large acknowledgement histories and evicts them after the latest acknowledgement', async () => {
    const largeValue = 'x'.repeat(128 * 1024)
    const formWrapper = mount(UserDataFormEditor, {
      props: {
        modelValue: { value: 'initial' },
        selectionKey: 'model-1/object-1',
        resetGeneration: 0,
        syncRevision: 1,
      },
    })
    const formSetup = (
      formWrapper.vm.$ as unknown as {
        setupState: {
          recordLocalSignature: (signature: string) => void
          signatureHistory: Map<string, number>
        }
      }
    ).setupState
    let latestSignature = ''

    for (let index = 0; index < 80; index += 1) {
      latestSignature = JSON.stringify({
        value: `${index}:${largeValue}`,
      })
      formSetup.recordLocalSignature(latestSignature)
    }

    expect(formSetup.signatureHistory.size).toBeLessThanOrEqual(64)
    expect(
      [...formSetup.signatureHistory.keys()].every(
        (fingerprint) => fingerprint.length <= 64,
      ),
    ).toBe(true)
    const formSequenceBeforeRepeat = Math.max(
      ...formSetup.signatureHistory.values(),
    )
    formSetup.recordLocalSignature(latestSignature)
    expect(Math.max(...formSetup.signatureHistory.values())).toBe(
      formSequenceBeforeRepeat + 1,
    )
    await formWrapper.setProps({
      modelValue: JSON.parse(latestSignature) as JsonObject,
    })
    expect(formSetup.signatureHistory.size).toBe(0)

    const jsonWrapper = mount(UserDataJsonEditor, {
      props: {
        modelValue: '{"value":"initial"}',
        selectionKey: 'model-1/object-1',
        resetGeneration: 0,
        syncRevision: 1,
      },
    })
    const jsonSetup = (
      jsonWrapper.vm.$ as unknown as {
        setupState: {
          recordLocalText: (value: string) => void
          textHistory: Map<string, number>
        }
      }
    ).setupState
    let latestText = ''

    for (let index = 0; index < 80; index += 1) {
      latestText = `{"value":"${index}:${largeValue}"}`
      jsonSetup.recordLocalText(latestText)
    }

    expect(jsonSetup.textHistory.size).toBeLessThanOrEqual(64)
    expect(
      [...jsonSetup.textHistory.keys()].every(
        (fingerprint) => fingerprint.length <= 64,
      ),
    ).toBe(true)
    const jsonSequenceBeforeRepeat = Math.max(
      ...jsonSetup.textHistory.values(),
    )
    jsonSetup.recordLocalText(latestText)
    expect(Math.max(...jsonSetup.textHistory.values())).toBe(
      jsonSequenceBeforeRepeat + 1,
    )
    await jsonWrapper.setProps({
      modelValue: latestText,
    })
    expect(jsonSetup.textHistory.size).toBe(0)
  })

  it('preserves invalid local form JSON and blocks switching to JSON mode', async () => {
    const draft = { nested: { safe: true } }
    const wrapper = mountInspector({
      draft,
      baseline: draft,
      jsonText: '{"nested":{"safe":true}}',
    })
    const localJson = rowByKey(wrapper, 'nested').find(
      '[data-testid="local-json"]',
    )

    await localJson.setValue('{')
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    expect(wrapper.emitted('invalid-edit')?.at(-1)).toEqual([
      expect.arrayContaining([
        expect.objectContaining({
          severity: 'error',
          message: expect.stringContaining('JSON 字段值无效'),
        }),
      ]),
      expect.objectContaining({
        draftRevision: 1,
        sequence: 1,
        modelId: selection.modelId,
        objectUuid: selection.uuid,
      }),
    ])
    await wrapper.find('[data-mode="json"]').trigger('click')

    expect(wrapper.emitted('request-mode')).toBeUndefined()
    expect(
      (rowByKey(wrapper, 'nested').find(
        '[data-testid="local-json"]',
      ).element as HTMLTextAreaElement).value,
    ).toBe('{')
  })

  it('clears form-local validation when a different object is selected', async () => {
    const draft = { nested: { safe: true } }
    const wrapper = mountInspector({
      draft,
      baseline: draft,
      jsonText: '{"nested":{"safe":true}}',
      dirty: true,
    })

    await rowByKey(wrapper, 'nested')
      .find('[data-testid="local-json"]')
      .setValue('{')
    expect(wrapper.find('[data-testid="apply"]').attributes()).toHaveProperty(
      'disabled',
    )

    await wrapper.setProps({
      selection: {
        ...selection,
        uuid: 'object-2' as SelectedObjectDto['uuid'],
        name: 'Second object',
      },
      draft: { ready: 'yes' },
      baseline: { ready: 'no' },
      jsonText: '{"ready":"yes"}',
      dirty: true,
    })

    expect(wrapper.find('[data-testid="apply"]').attributes()).not.toHaveProperty(
      'disabled',
    )
    expect(wrapper.text()).not.toContain('JSON 字段值无效')
  })

  it('moves roving-tab focus only after the parent confirms the requested mode', async () => {
    const wrapper = mountInspector()
    const inspector = wrapper.find('[data-testid="user-data-inspector"]')
    const title = wrapper.find('h2')
    const formTab = wrapper.find('[data-mode="form"]')
    const jsonTab = wrapper.find('[data-mode="json"]')

    expect(inspector.attributes('aria-labelledby')).toBe(title.attributes('id'))
    ;(formTab.element as HTMLButtonElement).focus()
    await formTab.trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.emitted('request-mode')?.at(-1)).toEqual(['json'])
    expect(document.activeElement).toBe(formTab.element)

    await wrapper.setProps({ mode: 'json' })
    expect(document.activeElement).toBe(jsonTab.element)

    await jsonTab.trigger('keydown', { key: 'Home' })
    expect(wrapper.emitted('request-mode')?.at(-1)).toEqual(['form'])
    expect(document.activeElement).toBe(jsonTab.element)

    await wrapper.setProps({ mode: 'form' })
    expect(document.activeElement).toBe(formTab.element)

    await formTab.trigger('keydown', { key: 'End' })
    expect(wrapper.emitted('request-mode')?.at(-1)).toEqual(['json'])
    expect(document.activeElement).toBe(formTab.element)

    await wrapper.setProps({ mode: 'json' })
    expect(document.activeElement).toBe(jsonTab.element)

    await jsonTab.trigger('keydown', { key: 'ArrowLeft' })
    expect(wrapper.emitted('request-mode')?.at(-1)).toEqual(['form'])
    expect(document.activeElement).toBe(jsonTab.element)

    await wrapper.setProps({ mode: 'form' })
    expect(document.activeElement).toBe(formTab.element)

    await formTab.trigger('keydown', { key: 'ArrowRight' })
    await wrapper.setProps({
      selection: {
        ...selection,
        uuid: 'object-2' as SelectedObjectDto['uuid'],
      },
    })
    await wrapper.setProps({ mode: 'json' })
    expect(document.activeElement).toBe(formTab.element)

    await wrapper.setProps({ mode: 'form' })
    ;(formTab.element as HTMLButtonElement).focus()
    await formTab.trigger('keydown', { key: 'ArrowRight' })
    await formTab.trigger('keydown', { key: 'Home' })
    await wrapper.setProps({ mode: 'json' })
    expect(document.activeElement).toBe(formTab.element)
  })

  it('accepts an older-looking JSON text unconditionally when selection identity changes', async () => {
    const wrapper = mountInspector({
      mode: 'json',
      draft: { name: 'a' },
      baseline: { name: 'a' },
      jsonText: '{"name":"a"}',
    })
    const textarea = wrapper.find('[data-testid="json-editor"]')

    await textarea.setValue('{"name":"b"}')
    const firstText = wrapper.emitted('update:json-text')?.at(-1)?.[0]
    await textarea.setValue('{"name":"c"}')

    await wrapper.setProps({
      selection: {
        ...selection,
        uuid: 'object-2' as SelectedObjectDto['uuid'],
        name: 'Second object',
      },
      draft: { name: 'b' },
      baseline: { name: 'b' },
      jsonText: firstText as string,
      dirty: false,
    })

    expect(
      (wrapper.find('[data-testid="json-editor"]')
        .element as HTMLTextAreaElement).value,
    ).toBe('{"name":"b"}')
  })
})
