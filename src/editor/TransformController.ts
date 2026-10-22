import type * as THREE from 'three'

import type {
  ObjectUuid,
  TransformMode,
  TransformSelectionState,
} from '@/types/editor'

export type TransformControlsEventType =
  | 'change'
  | 'mouseDown'
  | 'mouseUp'
  | 'objectChange'
  | 'dragging-changed'

export interface TransformControlsEvent {
  readonly value?: unknown
}

export interface TransformControlsPort {
  enabled: boolean
  readonly dragging: boolean
  readonly object?: THREE.Object3D
  addEventListener(
    type: TransformControlsEventType,
    listener: (event: TransformControlsEvent) => void,
  ): void
  removeEventListener(
    type: TransformControlsEventType,
    listener: (event: TransformControlsEvent) => void,
  ): void
  attach(object: THREE.Object3D): this
  detach(): this
  setMode(mode: TransformMode): void
  getHelper(): THREE.Object3D
  dispose(): void
}

export interface OrbitInteractionPort {
  enabled: boolean
}

export interface ObjectTransformSnapshot {
  readonly position: readonly [number, number, number]
  readonly quaternion: readonly [number, number, number, number]
  readonly scale: readonly [number, number, number]
}

export interface TransformControllerOptions {
  readonly helperLayer: THREE.Object3D
  readonly resolveObject: (uuid: ObjectUuid) => THREE.Object3D | undefined
  readonly isTransformable: (
    uuid: ObjectUuid,
    object: THREE.Object3D,
  ) => boolean
  readonly getOriginalTransform: (
    uuid: ObjectUuid,
  ) => ObjectTransformSnapshot | undefined
  readonly onTransformCommitted: (
    uuid: ObjectUuid,
    before: ObjectTransformSnapshot,
    after: ObjectTransformSnapshot,
  ) => void
  readonly onInteractionChanged?: (dragging: boolean) => void
  readonly requestRender: () => void
  readonly controlsFactory: (
    camera: THREE.Camera,
    domElement: HTMLElement,
  ) => TransformControlsPort
}

const TRANSFORM_EPSILON = 1e-10

export function captureObjectTransform(
  object: THREE.Object3D,
): ObjectTransformSnapshot {
  return {
    position: [object.position.x, object.position.y, object.position.z],
    quaternion: [
      object.quaternion.x,
      object.quaternion.y,
      object.quaternion.z,
      object.quaternion.w,
    ],
    scale: [object.scale.x, object.scale.y, object.scale.z],
  }
}

export function applyObjectTransform(
  object: THREE.Object3D,
  snapshot: ObjectTransformSnapshot,
): void {
  object.position.fromArray(snapshot.position)
  object.quaternion.fromArray(snapshot.quaternion)
  object.scale.fromArray(snapshot.scale)
  object.updateMatrix()
  object.updateWorldMatrix(false, true)
}

function componentEquals(left: number, right: number): boolean {
  return Math.abs(left - right) <= TRANSFORM_EPSILON
}

export function objectTransformsEqual(
  left: ObjectTransformSnapshot,
  right: ObjectTransformSnapshot,
): boolean {
  return (
    left.position.every((value, index) =>
      componentEquals(value, right.position[index]!),
    )
    && left.quaternion.every((value, index) =>
      componentEquals(value, right.quaternion[index]!),
    )
    && left.scale.every((value, index) =>
      componentEquals(value, right.scale[index]!),
    )
  )
}

export class TransformController {
  private controls: TransformControlsPort | undefined
  private orbit: OrbitInteractionPort | undefined
  private selectedUuid: ObjectUuid | null = null
  private dragStart: ObjectTransformSnapshot | undefined
  private orbitEnabledBeforeDrag: boolean | undefined
  private mode: TransformMode = 'translate'
  private enabled = true
  private suppressSelection = false
  private disposed = false

  private readonly handleChange = (): void => {
    this.options.requestRender()
  }

  private readonly handleObjectChange = (): void => {
    // Imported IFC placements keep an explicit matrix. TransformControls edits
    // TRS fields, so synchronize that matrix before rendering or exporting.
    const object = this.resolveSelectedObject()
    if (object !== undefined) {
      object.updateMatrix()
      object.updateWorldMatrix(false, true)
    }
    this.options.requestRender()
  }

  private readonly handleMouseDown = (): void => {
    const object = this.resolveSelectedObject()
    if (object === undefined) {
      this.dragStart = undefined
      return
    }
    this.dragStart = captureObjectTransform(object)
    this.suppressSelection = true
    this.options.onInteractionChanged?.(true)
  }

  private readonly handleMouseUp = (): void => {
    this.suppressSelection = true
    const uuid = this.selectedUuid
    const object = this.resolveSelectedObject()
    const before = this.dragStart
    this.dragStart = undefined
    this.options.onInteractionChanged?.(false)

    if (uuid === null || object === undefined || before === undefined) {
      return
    }
    const after = captureObjectTransform(object)
    if (!objectTransformsEqual(before, after)) {
      this.options.onTransformCommitted(uuid, before, after)
    }
    this.options.requestRender()
  }

  private readonly handleDraggingChanged = (
    event: TransformControlsEvent,
  ): void => {
    if (event.value === true) {
      this.suppressSelection = true
      this.claimOrbit()
    } else {
      this.releaseOrbit()
    }
    this.options.onInteractionChanged?.(event.value === true)
    this.options.requestRender()
  }

  constructor(private readonly options: TransformControllerOptions) {}

  mount(
    camera: THREE.Camera,
    domElement: HTMLElement,
    orbit: OrbitInteractionPort,
  ): void {
    if (this.disposed || this.controls !== undefined) {
      return
    }

    const controls = this.options.controlsFactory(camera, domElement)
    this.controls = controls
    this.orbit = orbit
    controls.enabled = this.enabled
    controls.setMode(this.mode)
    controls.addEventListener('change', this.handleChange)
    controls.addEventListener('objectChange', this.handleObjectChange)
    controls.addEventListener('mouseDown', this.handleMouseDown)
    controls.addEventListener('mouseUp', this.handleMouseUp)
    controls.addEventListener(
      'dragging-changed',
      this.handleDraggingChanged,
    )
    const helper = controls.getHelper()
    helper.name = 'editor-transform-controls'
    this.options.helperLayer.add(helper)
    controls.detach()
    this.syncAttachment()
    this.options.requestRender()
  }

  setSelection(uuid: ObjectUuid | null): void {
    if (this.disposed) {
      return
    }
    this.selectedUuid = uuid
    this.dragStart = undefined
    this.releaseOrbit()
    this.syncAttachment()
    this.options.requestRender()
  }

  setMode(mode: TransformMode): void {
    if (this.disposed || mode === this.mode) {
      return
    }
    this.mode = mode
    this.controls?.setMode(mode)
    this.options.requestRender()
  }

  getMode(): TransformMode {
    return this.mode
  }

  isDragging(): boolean {
    return this.dragStart !== undefined || this.controls?.dragging === true
  }

  setEnabled(enabled: boolean): void {
    if (this.disposed || enabled === this.enabled) {
      return
    }
    this.enabled = enabled
    if (this.controls !== undefined) {
      this.controls.enabled = enabled
    }
    if (!enabled) {
      this.dragStart = undefined
      this.releaseOrbit()
    }
    this.syncAttachment()
    this.options.requestRender()
  }

  getSelectionState(): TransformSelectionState {
    const uuid = this.selectedUuid
    const object = this.resolveSelectedObject()
    if (uuid === null || object === undefined) {
      return { transformable: false, resettable: false }
    }
    const original = this.options.getOriginalTransform(uuid)
    return {
      transformable: true,
      resettable:
        original !== undefined
        && !objectTransformsEqual(captureObjectTransform(object), original),
    }
  }

  resetSelection(): boolean {
    if (this.disposed || !this.enabled || this.isDragging()) {
      return false
    }
    const uuid = this.selectedUuid
    const object = this.resolveSelectedObject()
    if (uuid === null || object === undefined) {
      return false
    }
    const original = this.options.getOriginalTransform(uuid)
    if (original === undefined) {
      return false
    }
    const before = captureObjectTransform(object)
    if (objectTransformsEqual(before, original)) {
      return false
    }

    applyObjectTransform(object, original)
    const after = captureObjectTransform(object)
    this.options.onTransformCommitted(uuid, before, after)
    this.options.requestRender()
    return true
  }

  consumeSelectionSuppression(): boolean {
    const suppressed = this.suppressSelection || this.controls?.dragging === true
    this.suppressSelection = false
    return suppressed
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.selectedUuid = null
    this.dragStart = undefined
    this.releaseOrbit()

    const controls = this.controls
    this.controls = undefined
    this.orbit = undefined
    if (controls === undefined) {
      return
    }
    controls.removeEventListener('change', this.handleChange)
    controls.removeEventListener('objectChange', this.handleObjectChange)
    controls.removeEventListener('mouseDown', this.handleMouseDown)
    controls.removeEventListener('mouseUp', this.handleMouseUp)
    controls.removeEventListener(
      'dragging-changed',
      this.handleDraggingChanged,
    )
    controls.detach()
    controls.getHelper().removeFromParent()
    controls.dispose()
  }

  private resolveSelectedObject(): THREE.Object3D | undefined {
    const uuid = this.selectedUuid
    if (uuid === null) {
      return undefined
    }
    const object = this.options.resolveObject(uuid)
    return object !== undefined
      && this.options.isTransformable(uuid, object)
      ? object
      : undefined
  }

  private syncAttachment(): void {
    const controls = this.controls
    if (controls === undefined) {
      return
    }
    const object = this.enabled ? this.resolveSelectedObject() : undefined
    if (object === undefined) {
      controls.detach()
    } else {
      controls.attach(object)
    }
  }

  private claimOrbit(): void {
    const orbit = this.orbit
    if (orbit === undefined || this.orbitEnabledBeforeDrag !== undefined) {
      return
    }
    this.orbitEnabledBeforeDrag = orbit.enabled
    orbit.enabled = false
  }

  private releaseOrbit(): void {
    const orbit = this.orbit
    const previous = this.orbitEnabledBeforeDrag
    this.orbitEnabledBeforeDrag = undefined
    if (orbit !== undefined && previous !== undefined) {
      orbit.enabled = previous
    }
  }
}
