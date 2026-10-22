import { flushPromises, mount } from '@vue/test-utils'
import { ElTree, ElTreeV2 } from 'element-plus'
import {
  defineComponent,
  h,
  markRaw,
  nextTick,
  ref,
  shallowRef,
} from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import SceneTreePanel from '@/components/editor/SceneTreePanel.vue'
import type {
  ModelId,
  ObjectUuid,
  SceneTreeNodeDto,
} from '@/types/editor'

function objectNode(
  key: string,
  overrides: Partial<SceneTreeNodeDto> = {},
): SceneTreeNodeDto {
  return {
    key,
    kind: 'object',
    modelId: 'model-1' as ModelId,
    objectUuid: key as ObjectUuid,
    parentKey: 'scene-root',
    label: key,
    sourceName: 'assembly.glb',
    objectType: 'Mesh',
    userDataKeyCount: 0,
    hasUserData: false,
    isModelRoot: false,
    isDirtyModel: false,
    searchableText: `${key} mesh`,
    children: [],
    ...overrides,
  }
}

function scene(children: SceneTreeNodeDto[]): SceneTreeNodeDto[] {
  return [
    {
      key: 'scene-root',
      kind: 'virtual-root',
      label: '场景',
      userDataKeyCount: 0,
      hasUserData: false,
      isModelRoot: false,
      isDirtyModel: false,
      searchableText: '场景 scene',
      children,
    },
  ]
}

function flatScene(objectCount: number): SceneTreeNodeDto[] {
  const children = Array.from({ length: objectCount }, (_, index) =>
    objectNode(`object-${index}`, {
      isModelRoot: index === 0,
      parentKey: 'scene-root',
    }),
  )

  return scene(children)
}

function deepScene(objectCount: number): SceneTreeNodeDto[] {
  let child = objectNode(`deep-${objectCount - 1}`, {
    label: 'Deep Target',
    parentKey:
      objectCount === 1 ? 'scene-root' : `deep-${objectCount - 2}`,
    searchableText: 'deep target needle mesh',
  })

  for (let index = objectCount - 2; index >= 0; index -= 1) {
    child = objectNode(`deep-${index}`, {
      isModelRoot: index === 0,
      objectType: index === 0 ? 'Group' : 'Object3D',
      parentKey: index === 0 ? 'scene-root' : `deep-${index - 1}`,
      children: [child],
    })
  }

  return scene([child])
}

function selectionScene(): SceneTreeNodeDto[] {
  const target = objectNode('target', {
    label: 'Target Bolt',
    parentKey: 'group',
    searchableText: 'target bolt mesh serial',
    userDataKeyCount: 1,
    hasUserData: true,
  })
  const sibling = objectNode('sibling', {
    label: 'Hydraulic Hose',
    parentKey: 'group',
    searchableText: 'hydraulic hose line pressure',
    objectType: 'Line',
  })
  const group = objectNode('group', {
    label: 'Fastener Group',
    parentKey: 'model-root',
    searchableText: 'fastener group group',
    objectType: 'Group',
    children: [target, sibling],
  })
  const modelRoot = objectNode('model-root', {
    label: 'Assembly',
    parentKey: 'scene-root',
    isModelRoot: true,
    searchableText: 'assembly group assembly.glb',
    objectType: 'Group',
    children: [group],
  })

  return scene([modelRoot])
}

describe('SceneTreePanel', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it(
    'uses ElTree below 3,000 object nodes and ElTreeV2 at 3,000',
    async () => {
      const standard = mount(SceneTreePanel, {
        props: {
          nodes: flatScene(2_999),
          selectedKey: null,
        },
      })

      expect(standard.findComponent(ElTree).exists()).toBe(true)
      expect(standard.findComponent(ElTreeV2).exists()).toBe(false)
      expect(
        standard.get('[data-testid="scene-tree-standard"]').attributes(
          'data-object-count',
        ),
      ).toBe('2999')
      standard.unmount()

      const virtual = mount(SceneTreePanel, {
        props: {
          nodes: flatScene(3_000),
          selectedKey: null,
        },
      })

      expect(virtual.findComponent(ElTreeV2).exists()).toBe(true)
      expect(virtual.findComponent(ElTree).exists()).toBe(false)
      expect(
        virtual.get('[data-testid="scene-tree-virtual"]').attributes(
          'data-object-count',
        ),
      ).toBe('3000')
    },
    15_000,
  )

  it('renders the virtual root and compact object metadata without changing DTOs', async () => {
    const modelRoot = objectNode('model-root', {
      label: 'Valve Body',
      isModelRoot: true,
      isDirtyModel: true,
      hasUserData: true,
      userDataKeyCount: 3,
      objectType: 'Group',
    })
    const nodes = scene([modelRoot])
    const snapshot = structuredClone(nodes)
    const wrapper = mount(SceneTreePanel, {
      props: {
        nodes,
        selectedKey: null,
      },
    })

    expect(wrapper.get('[data-tree-key="scene-root"]').text()).toContain(
      '场景',
    )
    const row = wrapper.get('[data-tree-key="model-root"]')
    expect(row.text()).toContain('Group')
    expect(row.text()).toContain('Valve Body')
    expect(row.text()).toContain('userData 3')
    expect(row.text()).toContain('未导出')
    expect(row.text()).toContain('assembly.glb')

    await row.get('button[aria-label="导出模型 Valve Body"]').trigger('click')

    expect(wrapper.emitted('export-model')).toEqual([['model-1']])
    expect(wrapper.emitted('request-select')).toBeUndefined()
    expect(nodes).toEqual(snapshot)
  })

  it('shows model-root format and size with accessible per-model statistics', () => {
    const modelRoot = Object.assign(
      objectNode('model-root', {
        label: 'Assembly',
        isModelRoot: true,
        sourceName: 'assembly.obj',
        objectType: 'Group',
      }),
      {
        sourceFormat: 'obj' as const,
        sourceByteLength: 1_536,
        modelStatistics: {
          nodeCount: 12,
          meshCount: 6,
          triangleCount: 45_678,
          pointCount: 0,
          materialCount: 4,
          textureCount: 3,
          animationCount: 0,
        },
      },
    )
    const wrapper = mount(SceneTreePanel, {
      props: {
        nodes: scene([modelRoot]),
        selectedKey: null,
      },
    })
    const row = wrapper.get('[data-tree-key="model-root"]')
    const details = row.get('[data-model-details]')

    expect(row.text()).toContain('OBJ')
    expect(row.text()).toContain('1.5 KB')
    expect(details.attributes('aria-label')).toContain('节点 12')
    expect(details.attributes('aria-label')).toContain('三角面 45,678')
    expect(details.attributes('aria-label')).toContain('材质 4')
    expect(details.attributes('aria-label')).toContain('纹理 3')
  })

  it('keeps matching ancestors visible and emits controlled search changes', async () => {
    const wrapper = mount(SceneTreePanel, {
      attachTo: document.body,
      props: {
        nodes: selectionScene(),
        selectedKey: null,
        searchQuery: '',
      },
    })

    await wrapper.get('input[aria-label="搜索场景树"]').setValue('serial')
    expect(wrapper.emitted('update:search-query')).toEqual([['serial']])

    await wrapper.setProps({ searchQuery: 'serial' })
    await flushPromises()

    const sceneRow = wrapper.get('[data-tree-key="scene-root"]')
    const modelRow = wrapper.get('[data-tree-key="model-root"]')
    const groupRow = wrapper.get('[data-tree-key="group"]')
    const targetRow = wrapper.get('[data-tree-key="target"]')
    const siblingRow = wrapper.get('[data-tree-key="sibling"]')

    expect(sceneRow.attributes('data-search-visible')).toBe('true')
    expect(modelRow.attributes('data-search-visible')).toBe('true')
    expect(groupRow.attributes('data-search-visible')).toBe('true')
    expect(targetRow.attributes('data-search-match')).toBe('true')
    expect(siblingRow.attributes('data-search-visible')).toBe('false')
    expect(
      siblingRow.element
        .closest('.el-tree-node')
        ?.classList.contains('is-hidden'),
    ).toBe(true)
  })

  it('rolls an optimistic Tree highlight back to the authoritative selection', async () => {
    const oldNode = objectNode('old', {
      label: 'Existing selection',
      isModelRoot: true,
    })
    const nextNode = objectNode('next', { label: 'Requested selection' })
    const nodes = scene([oldNode, nextNode])
    const wrapper = mount(SceneTreePanel, {
      attachTo: document.body,
      props: {
        nodes,
        selectedKey: 'old',
        expandedKeys: ['scene-root'],
      },
    })
    await flushPromises()

    await wrapper.get('[data-tree-key="next"]').trigger('click')
    await flushPromises()

    expect(wrapper.emitted('request-select')).toEqual([['next']])
    expect(
      wrapper
        .get('[data-tree-key="old"]')
        .element.closest('.el-tree-node')
        ?.classList.contains('is-current'),
    ).toBe(true)
    expect(
      wrapper
        .get('[data-tree-key="next"]')
        .element.closest('.el-tree-node')
        ?.classList.contains('is-current'),
    ).toBe(false)
  })

  it('expands selected ancestors, reveals a standard-tree node, and reports keys', async () => {
    const wrapper = mount(SceneTreePanel, {
      attachTo: document.body,
      props: {
        nodes: selectionScene(),
        selectedKey: null,
        expandedKeys: ['scene-root', 'model-root'],
      },
    })

    await wrapper.setProps({ selectedKey: 'target' })
    await flushPromises()

    const updates = wrapper.emitted('update:expanded-keys') ?? []
    const lastUpdate = updates.at(-1)?.[0] as string[] | undefined
    expect(lastUpdate).toEqual(
      expect.arrayContaining(['scene-root', 'model-root', 'group']),
    )
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
    expect(
      wrapper
        .get('[data-tree-key="target"]')
        .element.closest('.el-tree-node')
        ?.classList.contains('is-current'),
    ).toBe(true)
  })

  it('uses TreeV2 explicit data, expanded, current, and scroll APIs', async () => {
    const nodes = flatScene(3_000)
    const wrapper = mount(SceneTreePanel, {
      props: {
        nodes,
        selectedKey: null,
        expandedKeys: ['scene-root'],
      },
    })
    await flushPromises()

    const tree = wrapper.getComponent(ElTreeV2)
    const controller = (
      tree.vm as unknown as {
        $: {
          exposed: {
            setData: (data: SceneTreeNodeDto[]) => void
            setExpandedKeys: (keys: string[]) => void
            setCurrentKey: (key: string) => void
            getCurrentKey: () => string | undefined
            scrollToNode: (key: string, strategy: string) => void
          }
        }
      }
    ).$.exposed
    const setData = vi.spyOn(controller, 'setData')
    const setExpandedKeys = vi.spyOn(controller, 'setExpandedKeys')
    const setCurrentKey = vi.spyOn(controller, 'setCurrentKey')
    const scrollToNode = vi.spyOn(controller, 'scrollToNode')
    const changedNodes = flatScene(3_000)
    changedNodes[0]!.label = '工作区'

    await wrapper.setProps({
      nodes: changedNodes,
      selectedKey: 'object-2999',
    })
    await nextTick()
    await flushPromises()

    expect(setData).toHaveBeenCalled()
    expect(setExpandedKeys).toHaveBeenCalledWith(
      expect.arrayContaining(['scene-root']),
    )
    expect(setCurrentKey).toHaveBeenCalledWith('object-2999')
    expect(scrollToNode).toHaveBeenCalledWith('object-2999', 'smart')

    await wrapper.setProps({ selectedKey: null })
    await flushPromises()
    expect(setCurrentKey.mock.calls).not.toContainEqual([null])
    expect(controller.getCurrentKey()).toBeUndefined()
  })

  it('remounts TreeV2 to clear a rejected click from a null authoritative selection', async () => {
    const wrapper = mount(SceneTreePanel, {
      props: {
        nodes: flatScene(3_000),
        selectedKey: null,
        expandedKeys: ['scene-root'],
        searchQuery: 'object-1',
      },
    })
    await flushPromises()

    const originalTree = wrapper.getComponent(ElTreeV2)
    const originalInstanceUid = originalTree.vm.$.uid

    await wrapper.get('[data-tree-key="object-1"]').trigger('click')
    await flushPromises()

    const restoredTree = wrapper.getComponent(ElTreeV2)
    const controller = (
      restoredTree.vm as unknown as {
        $: {
          exposed: {
            getCurrentKey: () => string | undefined
            getNode: (
              key: string,
            ) => { expanded: boolean } | undefined
          }
        }
      }
    ).$.exposed

    expect(wrapper.emitted('request-select')).toEqual([['object-1']])
    expect(restoredTree.vm.$.uid).not.toBe(originalInstanceUid)
    expect(controller.getCurrentKey()).toBeUndefined()
    expect(controller.getNode('scene-root')?.expanded).toBe(true)
    expect(
      wrapper
        .get('[data-tree-key="object-1"]')
        .attributes('data-search-match'),
    ).toBe('true')
    expect(
      wrapper
        .get('[data-tree-key="object-1"]')
        .element.closest('.el-tree-node')
        ?.classList.contains('is-current'),
    ).toBe(false)
  })

  it('does not remount TreeV2 when the parent accepts a selection request', async () => {
    const wrapper = mount(SceneTreePanel, {
      props: {
        nodes: flatScene(3_000),
        selectedKey: null,
        expandedKeys: ['scene-root'],
      },
    })
    await flushPromises()

    const originalInstanceUid = wrapper.getComponent(ElTreeV2).vm.$.uid

    const click = wrapper
      .get('[data-tree-key="object-1"]')
      .trigger('click')
    await wrapper.setProps({ selectedKey: 'object-1' })
    await click
    await flushPromises()

    const acceptedTree = wrapper.getComponent(ElTreeV2)
    const controller = (
      acceptedTree.vm as unknown as {
        $: {
          exposed: {
            getCurrentKey: () => string | undefined
          }
        }
      }
    ).$.exposed

    expect(wrapper.emitted('request-select')).toEqual([['object-1']])
    expect(acceptedTree.vm.$.uid).toBe(originalInstanceUid)
    expect(controller.getCurrentKey()).toBe('object-1')
  })

  it('flattens a 10,000-level virtual hierarchy without losing search, selection, or reveal', async () => {
    const nodes = shallowRef(markRaw(deepScene(10_000)))
    const selectedKey = ref<string | null>(null)
    const searchQuery = ref('')
    const requests: string[] = []
    const Harness = defineComponent({
      setup() {
        return () =>
          h(SceneTreePanel, {
            nodes: nodes.value,
            selectedKey: selectedKey.value,
            searchQuery: searchQuery.value,
            onRequestSelect: (uuid: ObjectUuid) => requests.push(uuid),
          })
      },
    })
    const wrapper = mount(Harness)
    await flushPromises()

    const panel = wrapper.getComponent(SceneTreePanel)
    const tree = panel.getComponent(ElTreeV2)
    expect(tree.attributes('data-hierarchy-mode')).toBe('flattened')

    const changedNodes = markRaw(deepScene(10_000))
    changedNodes[0]!.label = 'Deep workspace'
    nodes.value = changedNodes
    searchQuery.value = 'needle'
    selectedKey.value = 'deep-9999'
    await nextTick()
    await flushPromises()

    const target = panel.get('[data-tree-key="deep-9999"]')
    expect(target.text()).toContain('Deep Target')
    expect(target.text()).toContain('层级 10000')
    expect(target.attributes('data-search-match')).toBe('true')
    expect(
      target.element.closest('.el-tree-node')?.classList.contains(
        'is-current',
      ),
    ).toBe(true)

    await target.trigger('click')
    expect(requests).toEqual(['deep-9999'])
  })
})
