import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { SelectionController, type RaycasterPort } from '@/editor/SelectionController'
import type { ObjectUuid } from '@/types/editor'

const RECT = { left: 20, top: 30, width: 800, height: 600 } as DOMRect

function pointCloud(positions = [0, 0, 0]): THREE.Points {
  return new THREE.Points(
    new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(positions, 3)),
    new THREE.PointsMaterial({ size: 3, sizeAttenuation: false }),
  )
}

function controllerFor(camera: THREE.Camera, roots: THREE.Object3D[], raycaster?: RaycasterPort): SelectionController {
  return new SelectionController({
    camera, helperLayer: new THREE.Group(), listModelRoots: () => roots,
    resolveObject: (uuid) => roots.flatMap((root) => [root, ...root.children]).find((object) => object.uuid === uuid),
    getViewportRect: () => RECT, onSelectionRendered: () => undefined, requestRender: () => undefined,
    raycaster,
  })
}

function screen(camera: THREE.Camera, world: THREE.Vector3): THREE.Vector2 {
  camera.updateMatrixWorld()
  const ndc = world.clone().project(camera)
  return new THREE.Vector2(RECT.left + (ndc.x + 1) * RECT.width / 2, RECT.top + (1 - ndc.y) * RECT.height / 2)
}

function selectionHarness(root: THREE.Object3D) {
  const helperLayer = new THREE.Group()
  const controller = new SelectionController({
    camera: new THREE.PerspectiveCamera(),
    helperLayer,
    listModelRoots: () => [root],
    resolveObject: (uuid) => root.getObjectByProperty('uuid', uuid),
    getViewportRect: () => RECT,
    onSelectionRendered: () => undefined,
    requestRender: () => undefined,
  })
  const getHelper = (): THREE.Box3Helper => {
    const helper = helperLayer.getObjectByName('editor-selection-helper')
    expect(helper).toBeInstanceOf(THREE.Box3Helper)
    return helper as THREE.Box3Helper
  }
  return { controller, helperLayer, getHelper }
}

function expectMatchingBounds(actual: THREE.Box3, expected: THREE.Box3): void {
  for (const key of ['min', 'max'] as const) {
    for (const axis of ['x', 'y', 'z'] as const) {
      expect(actual[key][axis]).toBeCloseTo(expected[key][axis], 8)
    }
  }
}

describe('SelectionController selection bounds', () => {
  it('preserves millimeter extents at large point-cloud origins without changing model data', () => {
    const points = pointCloud([0, 0, 0, 0.001, 0.001, 0.001])
    points.position.set(600_000, 5_000_000, 100)
    points.userData = { surveyId: 'site-a' }
    const positions = Array.from(points.geometry.getAttribute('position').array)
    const { controller, getHelper } = selectionHarness(points)
    controller.setSelection(points.uuid as ObjectUuid)
    const helper = getHelper()
    helper.updateMatrixWorld(true)
    const renderedBounds = new THREE.Box3().setFromObject(helper)
    const size = renderedBounds.getSize(new THREE.Vector3())

    expectMatchingBounds(renderedBounds, new THREE.Box3().setFromObject(points))
    for (const axis of ['x', 'y', 'z'] as const) {
      expect(size[axis]).toBeCloseTo(0.001, 8)
    }
    expect(Array.from(helper.geometry.getAttribute('position').array).every((value) => Math.abs(value) === 1)).toBe(true)
    expect(Array.from(points.geometry.getAttribute('position').array)).toEqual(positions)
    expect(points.userData).toEqual({ surveyId: 'site-a' })
    expect(helper.material).toMatchObject({ toneMapped: false, transparent: true, opacity: 0.8, depthWrite: false, depthTest: true })
    expect(helper.layers.mask).toBe(1 << 1)
    controller.dispose()
  })

  it('follows ancestor and object transforms and returns to the original bounds after reset', () => {
    const root = new THREE.Group()
    const points = pointCloud([-1, -2, -3, 1, 2, 3])
    root.add(points)
    const { controller, getHelper } = selectionHarness(root)
    controller.setSelection(points.uuid as ObjectUuid)
    const helper = getHelper()
    const originalBounds = helper.box.clone()

    root.position.set(20, 30, 40)
    root.rotation.y = Math.PI / 3
    root.scale.set(2, 0.5, 3)
    points.position.set(-2, 5, 1)
    points.rotation.x = Math.PI / 4
    points.scale.set(0.5, 2, 1)
    controller.update()
    helper.updateMatrixWorld(true)
    root.updateWorldMatrix(true, true)
    const transformedBounds = new THREE.Box3().setFromObject(points)
    expectMatchingBounds(helper.box, transformedBounds)
    expectMatchingBounds(new THREE.Box3().setFromObject(helper), transformedBounds)
    expect(helper.box.equals(originalBounds)).toBe(false)

    for (const object of [root, points]) {
      object.position.set(0, 0, 0)
      object.rotation.set(0, 0, 0)
      object.scale.set(1, 1, 1)
    }
    controller.update()
    helper.updateMatrixWorld(true)
    expectMatchingBounds(helper.box, originalBounds)
    expectMatchingBounds(new THREE.Box3().setFromObject(helper), originalBounds)
    controller.dispose()
  })

  it('refreshes the box after animation advances', () => {
    const points = pointCloud([-1, 0, 0, 1, 0, 0])
    const mixer = new THREE.AnimationMixer(points)
    const clip = new THREE.AnimationClip('move', 1, [
      new THREE.NumberKeyframeTrack('.position[x]', [0, 1], [0, 10]),
    ])
    mixer.clipAction(clip).play()
    const { controller, getHelper } = selectionHarness(points)
    controller.setSelection(points.uuid as ObjectUuid)
    mixer.update(0.5)
    controller.update()
    expect(getHelper().box.min.x).toBeCloseTo(4)
    expect(getHelper().box.max.x).toBeCloseTo(6)
    mixer.stopAllAction()
    mixer.uncacheRoot(points)
    controller.dispose()
  })

  it('hides empty selected nodes and restores their box when geometry becomes available', () => {
    const root = new THREE.Group()
    const { controller, getHelper } = selectionHarness(root)
    controller.setSelection(root.uuid as ObjectUuid)
    const helper = getHelper()
    expect(helper.visible).toBe(false)
    expect(controller.getSelection()).toBe(root.uuid)

    const points = pointCloud([0, 0, 0, 1, 1, 1])
    root.add(points)
    controller.update()
    expect(helper.visible).toBe(true)
    expectMatchingBounds(helper.box, new THREE.Box3().setFromObject(root))
    root.remove(points)
    controller.update()
    expect(helper.visible).toBe(false)
    expect(helper.box.isEmpty()).toBe(true)
    controller.dispose()
  })

  it('disposes only helper resources once when selection clears or the controller is disposed', () => {
    const points = pointCloud()
    const disposeModelGeometry = vi.spyOn(points.geometry, 'dispose')
    const disposeModelMaterial = vi.spyOn(points.material as THREE.PointsMaterial, 'dispose')
    const { controller, helperLayer, getHelper } = selectionHarness(points)
    controller.setSelection(points.uuid as ObjectUuid)
    const first = getHelper()
    const disposeFirstGeometry = vi.spyOn(first.geometry, 'dispose')
    const disposeFirstMaterial = vi.spyOn(first.material as THREE.LineBasicMaterial, 'dispose')
    controller.setSelection(null)
    expect(helperLayer.children).toHaveLength(0)
    controller.update()

    controller.setSelection(points.uuid as ObjectUuid)
    const second = getHelper()
    const disposeSecondGeometry = vi.spyOn(second.geometry, 'dispose')
    const disposeSecondMaterial = vi.spyOn(second.material as THREE.LineBasicMaterial, 'dispose')
    controller.dispose()
    controller.dispose()
    controller.update()
    expect(helperLayer.children).toHaveLength(0)
    expect(controller.getSelection()).toBeNull()
    for (const dispose of [disposeFirstGeometry, disposeFirstMaterial, disposeSecondGeometry, disposeSecondMaterial]) {
      expect(dispose).toHaveBeenCalledTimes(1)
    }
    expect(disposeModelGeometry).not.toHaveBeenCalled()
    expect(disposeModelMaterial).not.toHaveBeenCalled()
  })
})

describe('SelectionController screen-space point picking', () => {
  it.each([0.001, 1, 1_000_000])('uses the same 5px target for perspective clouds at scale %s', (scale) => {
    const camera = new THREE.PerspectiveCamera(60, RECT.width / RECT.height, scale / 100, scale * 100)
    camera.position.z = 10 * scale
    const points = pointCloud([-scale, 0, 0, scale, 0, 0])
    const controller = controllerFor(camera, [points])
    const target = screen(camera, new THREE.Vector3(scale, 0, 0))
    expect(controller.pick(target.x, target.y)).toBe(points.uuid)
    expect(controller.pick(target.x + 4, target.y)).toBe(points.uuid)
    expect(controller.pick(target.x + 6, target.y)).toBeNull()
    expect(controller.pick(RECT.left + RECT.width / 2, RECT.top + RECT.height / 2)).toBeNull()
  })

  it.each([0.25, 1, 4])('accounts for orthographic zoom %s and nonuniform ancestor scale', (zoom) => {
    const camera = new THREE.OrthographicCamera(-8, 8, 6, -6, 0.01, 100)
    camera.position.z = 10
    camera.zoom = zoom
    camera.updateProjectionMatrix()
    const root = new THREE.Group()
    root.scale.set(2, 0.25, 3)
    const points = pointCloud([0.5, 0, 0])
    root.add(points)
    const controller = controllerFor(camera, [root])
    const target = screen(camera, new THREE.Vector3(1, 0, 0))
    expect(controller.pick(target.x, target.y + 4)).toBe(points.uuid)
    expect(controller.pick(target.x, target.y + 6)).toBeNull()
  })

  it('rejects clipped points and respects indexed draw ranges and raycaster layers', () => {
    const camera = new THREE.PerspectiveCamera(60, RECT.width / RECT.height, 0.1, 100)
    camera.position.z = 10
    const points = pointCloud([0, 0, 20, 0, 0, -200, 0, 0, 9.99, -1, 0, 0, 1, 0, 0])
    points.geometry.setIndex([0, 1, 2, 3, 4])
    const controller = controllerFor(camera, [points])
    const center = screen(camera, new THREE.Vector3())
    expect(controller.pick(center.x, center.y)).toBeNull()
    points.geometry.setDrawRange(4, 1)
    const excluded = screen(camera, new THREE.Vector3(-1, 0, 0))
    const included = screen(camera, new THREE.Vector3(1, 0, 0))
    expect(controller.pick(excluded.x, excluded.y)).toBeNull()
    expect(controller.pick(included.x, included.y)).toBe(points.uuid)
    points.layers.set(1)
    expect(controller.pick(included.x, included.y)).toBeNull()
  })

  it('chooses the nearest point or surface without letting distant points select through meshes', () => {
    const camera = new THREE.PerspectiveCamera(60, RECT.width / RECT.height, 0.1, 100)
    camera.position.z = 10
    const points = pointCloud()
    const front = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshBasicMaterial())
    front.position.z = 2
    const controller = controllerFor(camera, [points, front])
    const target = screen(camera, new THREE.Vector3())
    expect(controller.pick(target.x, target.y)).toBe(front.uuid)
    points.position.z = 3
    expect(controller.pick(target.x, target.y)).toBe(points.uuid)
  })

  it('preserves injected raycaster behavior and its recursive=false target contract', () => {
    const camera = new THREE.PerspectiveCamera()
    const points = pointCloud()
    const mesh = new THREE.Mesh()
    const injected: RaycasterPort = {
      setFromCamera: vi.fn(), intersectObjects: vi.fn(() => [{ object: points }]),
    }
    const controller = controllerFor(camera, [points, mesh], injected)
    expect(controller.pick(30, 40)).toBe(points.uuid as ObjectUuid)
    expect(injected.intersectObjects).toHaveBeenCalledWith([points, mesh], false)
  })

  it('honors an injected native raycaster near and far distances', () => {
    const camera = new THREE.PerspectiveCamera(60, RECT.width / RECT.height, 0.1, 100)
    camera.position.z = 10
    const points = pointCloud()
    const raycaster = new THREE.Raycaster()
    const controller = controllerFor(camera, [points], raycaster)
    const target = screen(camera, new THREE.Vector3())
    raycaster.near = 11
    expect(controller.pick(target.x, target.y)).toBeNull()
    raycaster.near = 0
    raycaster.far = 9
    expect(controller.pick(target.x, target.y)).toBeNull()
    raycaster.far = 11
    expect(controller.pick(target.x, target.y)).toBe(points.uuid)
  })
})
