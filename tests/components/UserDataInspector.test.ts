import { mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import UserDataInspector from '@/components/editor/UserDataInspector.vue'
import type { SelectedObjectDto } from '@/types/editor'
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
    expect(wrapper.text()).toContain('Field names must be unique')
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
    expect(wrapper.text()).toContain('Invalid JSON')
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

  it('renders virtual-root and empty selections as read-only states', () => {
    const virtualRoot = mountInspector({
      selection: null,
      isVirtualRoot: true,
      draft: null,
      baseline: null,
      jsonText: '',
    })

    expect(virtualRoot.text()).toContain('Scene root')
    expect(virtualRoot.text()).toContain('read-only')
    expect(virtualRoot.find('[data-testid="form-editor"]').exists()).toBe(false)
    expect(virtualRoot.find('[data-testid="json-editor"]').exists()).toBe(false)
    expect(virtualRoot.find('[data-testid="apply"]').exists()).toBe(false)

    const noSelection = mountInspector({
      selection: null,
      draft: null,
      baseline: null,
      jsonText: '',
    })
    expect(noSelection.text()).toContain('Select an object')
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
    expect(note.text()).toContain('not authored as a glTF extension')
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
    expect(wrapper.text()).toContain('finite number')
    expect(wrapper.emitted('update:draft') ?? []).toHaveLength(updateCount)

    await number.setValue('NaN')
    expect(wrapper.text()).toContain('finite number')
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

    expect(tabs.attributes('aria-label')).toBe('Metadata editor mode')
    expect(jsonTab.attributes('role')).toBe('tab')
    expect(jsonTab.attributes('aria-selected')).toBe('true')
    expect(textarea.attributes('aria-label')).toBe('userData JSON')
    expect(textarea.attributes('spellcheck')).toBe('false')

    await textarea.trigger('input')
    expect(textarea.attributes('aria-invalid')).toBe('true')
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
  })
})
