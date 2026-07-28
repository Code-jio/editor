import * as THREE from 'three'

import type { ObjectUuid } from '@/types/editor'

export interface RaycastHit {
  readonly object: THREE.Object3D
}

export interface RaycasterPort {
  setFromCamera(
    coordinates: THREE.Vector2,
    camera: THREE.Camera,
  ): void
  intersectObjects(
    objects: THREE.Object3D[],
    recursive: boolean,
  ): readonly RaycastHit[]
}

export interface SelectionControllerOptions {
  camera: THREE.Camera
  helperLayer: THREE.Object3D
  listModelRoots(): readonly THREE.Object3D[]
  resolveObject(uuid: ObjectUuid): THREE.Object3D | undefined
  getViewportRect(): DOMRect | undefined
  onSelectionRendered(uuid: ObjectUuid | null): void
  requestRender(): void
  raycaster?: RaycasterPort
}

const HELPER_LAYER = 1
const SELECTION_HELPER_NAME = 'editor-selection-helper'

function runCleanupActions(actions: readonly (() => void)[]): void {
  let firstError: unknown

  for (const action of actions) {
    try {
      action()
    } catch (error: unknown) {
      firstError ??= error
    }
  }

  if (firstError !== undefined) {
    throw firstError
  }
}

function isRaycastTarget(object: THREE.Object3D): boolean {
  return (
    object instanceof THREE.Mesh ||
    object instanceof THREE.SkinnedMesh ||
    object instanceof THREE.Line ||
    object instanceof THREE.Points
  )
}

function collectRaycastTargets(
  roots: readonly THREE.Object3D[],
): THREE.Object3D[] {
  const targets: THREE.Object3D[] = []
  for (const root of roots) {
    root.traverse((object) => {
      if (isRaycastTarget(object)) {
        targets.push(object)
      }
    })
  }
  return targets
}

export class SelectionController {
  private readonly raycaster: RaycasterPort
  private helper: THREE.BoxHelper | undefined
  private selectedUuid: ObjectUuid | null = null
  private disposed = false

  constructor(private readonly options: SelectionControllerOptions) {
    this.raycaster = options.raycaster ?? new THREE.Raycaster()
  }

  pick(clientX: number, clientY: number): ObjectUuid | null {
    if (this.disposed) {
      return null
    }

    const rect = this.options.getViewportRect()
    if (rect === undefined || rect.width <= 0 || rect.height <= 0) {
      return null
    }

    const roots = this.options.listModelRoots()
    for (const root of roots) {
      root.updateWorldMatrix(true, true)
    }
    this.options.camera.updateMatrixWorld()

    const coordinates = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    )
    this.raycaster.setFromCamera(coordinates, this.options.camera)
    const intersection = this.raycaster.intersectObjects(
      collectRaycastTargets(roots),
      false,
    )[0]

    return intersection === undefined
      ? null
      : (intersection.object.uuid as ObjectUuid)
  }

  setSelection(uuid: ObjectUuid | null): void {
    if (this.disposed || uuid === this.selectedUuid) {
      return
    }

    let firstError: unknown
    try {
      this.removeHelper()
    } catch (error: unknown) {
      firstError = error
    }

    const object = uuid === null ? undefined : this.options.resolveObject(uuid)
    this.selectedUuid = object === undefined ? null : uuid

    if (object !== undefined) {
      try {
        const helper = new THREE.BoxHelper(object, 0x35c9ff)
        helper.name = SELECTION_HELPER_NAME
        helper.layers.set(HELPER_LAYER)
        this.helper = helper
        this.options.helperLayer.add(helper)
      } catch (error: unknown) {
        firstError ??= error
        this.selectedUuid = null
        try {
          this.removeHelper()
        } catch (cleanupError: unknown) {
          firstError ??= cleanupError
        }
      }
    }

    runCleanupActions([
      () => {
        if (firstError !== undefined) {
          throw firstError
        }
      },
      () => this.options.onSelectionRendered(this.selectedUuid),
      () => this.options.requestRender(),
    ])
  }

  getSelection(): ObjectUuid | null {
    return this.selectedUuid
  }

  update(): void {
    this.helper?.update()
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.selectedUuid = null
    this.removeHelper()
  }

  private removeHelper(): void {
    const helper = this.helper
    if (helper === undefined) {
      return
    }

    this.helper = undefined
    runCleanupActions([
      () => helper.removeFromParent(),
      () => helper.geometry.dispose(),
      () => helper.material.dispose(),
    ])
  }
}
