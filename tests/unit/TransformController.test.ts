import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import {
  captureObjectTransform,
  TransformController,
  type OrbitInteractionPort,
  type TransformControlsEvent,
  type TransformControlsEventType,
  type TransformControlsPort,
} from '@/editor/TransformController'
import type { ObjectUuid } from '@/types/editor'

class FakeTransformControls implements TransformControlsPort {
  readonly helper = new THREE.Group()
  readonly listeners = new Map<
    TransformControlsEventType,
    Set<(event: TransformControlsEvent) => void>
  >()
  enabled = true
  dragging = false
  object: THREE.Object3D | undefined
  mode: 'translate' | 'rotate' | 'scale' = 'translate'
  disposeCount = 0

  addEventListener(
    type: TransformControlsEventType,
    listener: (event: TransformControlsEvent) => void,
  ): void {
    const listeners = this.listeners.get(type) ?? new Set()
    listeners.add(listener)
    this.listeners.set(type, listeners)
  }

  removeEventListener(
    type: TransformControlsEventType,
    listener: (event: TransformControlsEvent) => void,
  ): void {
    this.listeners.get(type)?.delete(listener)
  }

  attach(object: THREE.Object3D): this {
    this.object = object
    this.helper.visible = true
    return this
  }

  detach(): this {
    this.object = undefined
    this.helper.visible = false
    return this
  }

  setMode(mode: 'translate' | 'rotate' | 'scale'): void {
    this.mode = mode
  }

  getHelper(): THREE.Object3D {
    return this.helper
  }

  dispose(): void {
    this.disposeCount += 1
    this.listeners.clear()
  }

  dispatch(
    type: TransformControlsEventType,
    event: TransformControlsEvent = {},
  ): void {
    if (type === 'dragging-changed') {
      this.dragging = event.value === true
    }
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event)
    }
  }
}

function createHarness(options?: { transformable?: boolean }) {
  const object = new THREE.Mesh()
  object.name = 'EditablePart'
  object.position.set(1, 2, 3)
  object.rotation.set(0.1, 0.2, 0.3)
  object.scale.set(1, 1.5, 2)
  const uuid = object.uuid as ObjectUuid
  const original = captureObjectTransform(object)
  const controls = new FakeTransformControls()
  const orbit: OrbitInteractionPort = { enabled: true }
  const helperLayer = new THREE.Group()
  const commit = vi.fn()
  const requestRender = vi.fn()
  const controller = new TransformController({
    helperLayer,
    resolveObject: (candidate) =>
      candidate === uuid ? object : undefined,
    isTransformable: () => options?.transformable ?? true,
    getOriginalTransform: (candidate) =>
      candidate === uuid ? original : undefined,
    onTransformCommitted: commit,
    requestRender,
    controlsFactory: () => controls,
  })
  controller.mount(
    new THREE.PerspectiveCamera(),
    {} as HTMLElement,
    orbit,
  )

  return {
    commit,
    controller,
    controls,
    helperLayer,
    object,
    orbit,
    original,
    requestRender,
    uuid,
  }
}

describe('TransformController', () => {
  it('updates explicit placement matrices during a drag and restores them on reset', () => {
    const harness = createHarness()
    harness.object.updateMatrix()
    harness.object.matrixAutoUpdate = false
    const initialMatrix = harness.object.matrix.clone()
    harness.controller.setSelection(harness.uuid)
    harness.controls.dispatch('mouseDown')
    harness.object.position.x += 5
    harness.controls.dispatch('objectChange')
    expect(new THREE.Vector3().setFromMatrixPosition(harness.object.matrixWorld).x).toBe(6)
    harness.controls.dispatch('mouseUp')
    expect(harness.commit).toHaveBeenCalledOnce()
    harness.controller.resetSelection()
    expect(harness.object.matrix.equals(initialMatrix)).toBe(true)
    expect(harness.object.matrixAutoUpdate).toBe(false)
    harness.controller.dispose()
  })

  it('attaches only eligible selections and switches transform modes', () => {
    const harness = createHarness()

    harness.controller.setSelection(harness.uuid)
    expect(harness.controls.object).toBe(harness.object)
    expect(harness.helperLayer.children).toEqual([harness.controls.helper])
    expect(harness.controller.getSelectionState()).toEqual({
      transformable: true,
      resettable: false,
    })

    harness.controller.setMode('rotate')
    expect(harness.controls.mode).toBe('rotate')
    expect(harness.controller.getMode()).toBe('rotate')

    harness.controller.setSelection(null)
    expect(harness.controls.object).toBeUndefined()
    expect(harness.controller.getSelectionState()).toEqual({
      transformable: false,
      resettable: false,
    })
  })

  it('keeps ineligible selections detached', () => {
    const harness = createHarness({ transformable: false })

    harness.controller.setSelection(harness.uuid)

    expect(harness.controls.object).toBeUndefined()
    expect(harness.controller.getSelectionState().transformable).toBe(false)
  })

  it('renders live changes but commits exactly once on mouse up', () => {
    const harness = createHarness()
    harness.controller.setSelection(harness.uuid)

    harness.controls.dispatch('mouseDown')
    harness.controls.dispatch('dragging-changed', { value: true })
    harness.object.position.x = 9
    harness.controls.dispatch('objectChange')

    expect(harness.orbit.enabled).toBe(false)
    expect(harness.requestRender).toHaveBeenCalled()
    expect(harness.commit).not.toHaveBeenCalled()

    harness.controls.dispatch('dragging-changed', { value: false })
    harness.controls.dispatch('mouseUp')

    expect(harness.orbit.enabled).toBe(true)
    expect(harness.commit).toHaveBeenCalledTimes(1)
    expect(harness.commit).toHaveBeenCalledWith(
      harness.uuid,
      harness.original,
      captureObjectTransform(harness.object),
    )
    expect(harness.controller.getSelectionState().resettable).toBe(true)
    expect(harness.controller.consumeSelectionSuppression()).toBe(true)
    expect(harness.controller.consumeSelectionSuppression()).toBe(false)
  })

  it('does not commit an unchanged drag', () => {
    const harness = createHarness()
    harness.controller.setSelection(harness.uuid)

    harness.controls.dispatch('mouseDown')
    harness.controls.dispatch('mouseUp')

    expect(harness.commit).not.toHaveBeenCalled()
  })

  it('restores the imported local transform and records one reset', () => {
    const harness = createHarness()
    harness.controller.setSelection(harness.uuid)
    harness.object.position.set(8, 7, 6)
    harness.object.quaternion.setFromEuler(new THREE.Euler(1, 0.5, 0.25))
    harness.object.scale.set(3, 4, 5)

    expect(harness.controller.resetSelection()).toBe(true)
    expect(captureObjectTransform(harness.object)).toEqual(harness.original)
    expect(harness.commit).toHaveBeenCalledTimes(1)
    expect(harness.controller.getSelectionState().resettable).toBe(false)
    expect(harness.controller.resetSelection()).toBe(false)
  })

  it('detaches while disabled and restores selection when re-enabled', () => {
    const harness = createHarness()
    harness.controller.setSelection(harness.uuid)

    harness.controller.setEnabled(false)
    expect(harness.controls.enabled).toBe(false)
    expect(harness.controls.object).toBeUndefined()

    harness.controller.setEnabled(true)
    expect(harness.controls.enabled).toBe(true)
    expect(harness.controls.object).toBe(harness.object)
  })

  it('restores orbit ownership and removes helper resources on dispose', () => {
    const harness = createHarness()
    harness.controller.setSelection(harness.uuid)
    harness.controls.dispatch('dragging-changed', { value: true })

    harness.controller.dispose()

    expect(harness.orbit.enabled).toBe(true)
    expect(harness.controls.disposeCount).toBe(1)
    expect(harness.controls.helper.parent).toBeNull()
    expect(harness.controls.listeners.size).toBe(0)
  })
})
