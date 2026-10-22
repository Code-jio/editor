import * as THREE from 'three'

import { runCleanupActions } from '@/editor/cleanup'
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
const POINT_PICK_RADIUS_PX = 5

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

function pickNativeTargets(
  raycaster: THREE.Raycaster,
  camera: THREE.Camera,
  targets: readonly THREE.Object3D[],
  coordinates: THREE.Vector2,
  width: number,
  height: number,
): RaycastHit | undefined {
  const surfaceHit = raycaster.intersectObjects(
    targets.filter((object) => !(object instanceof THREE.Points)), false,
  )[0]
  let nearest: RaycastHit | undefined = surfaceHit
  let nearestDistance = surfaceHit?.distance ?? Infinity
  const viewProjection = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  const localToClip = new THREE.Matrix4()
  const clip = new THREE.Vector4()
  const worldPoint = new THREE.Vector3()

  for (const object of targets) {
    if (!(object instanceof THREE.Points) || !object.layers.test(raycaster.layers)) continue
    const geometry = object.geometry
    const position = geometry.getAttribute('position')
    if (position === undefined) continue
    const index = geometry.getIndex()
    const start = Math.max(0, geometry.drawRange.start)
    const end = Math.min(index?.count ?? position.count, geometry.drawRange.start + geometry.drawRange.count)
    localToClip.multiplyMatrices(viewProjection, object.matrixWorld)

    // A world-unit threshold changes apparent hit size with zoom and scene
    // scale. Project points directly so sparse clouds have a consistent CSS
    // pixel target, including non-uniform scaling in ancestor transforms.
    for (let entry = start; entry < end; entry += 1) {
      const vertex = index?.getX(entry) ?? entry
      const x = position.getX(vertex)
      const y = position.getY(vertex)
      const z = position.getZ(vertex)
      clip.set(x, y, z, 1).applyMatrix4(localToClip)
      if (clip.w <= 0 || clip.z < -clip.w || clip.z > clip.w) continue
      const dx = (clip.x / clip.w - coordinates.x) * width / 2
      const dy = (clip.y / clip.w - coordinates.y) * height / 2
      const pixelDistanceSquared = dx * dx + dy * dy
      if (!Number.isFinite(pixelDistanceSquared) || pixelDistanceSquared > POINT_PICK_RADIUS_PX ** 2) continue
      worldPoint.set(x, y, z).applyMatrix4(object.matrixWorld).sub(raycaster.ray.origin)
      const distance = worldPoint.dot(raycaster.ray.direction)
      if (distance < raycaster.near || distance > raycaster.far || distance >= nearestDistance) continue
      nearest = { object }
      nearestDistance = distance
    }
  }
  return nearest
}

export class SelectionController {
  private readonly raycaster: RaycasterPort
  private helper: THREE.Box3Helper | undefined
  private helperObject: THREE.Object3D | undefined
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
    const targets = collectRaycastTargets(roots)
    const intersection = this.raycaster instanceof THREE.Raycaster
      ? pickNativeTargets(this.raycaster, this.options.camera, targets, coordinates, rect.width, rect.height)
      : this.raycaster.intersectObjects(targets, false)[0]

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
        // Keep helper vertices near the origin: world-space Float32 vertices
        // lose small extents around large point-cloud coordinate offsets.
        const helper = new THREE.Box3Helper(new THREE.Box3(), 0xdf946f)
        helper.name = SELECTION_HELPER_NAME
        helper.layers.set(HELPER_LAYER)
        const materials = Array.isArray(helper.material) ? helper.material : [helper.material]
        for (const material of materials) {
          material.toneMapped = false
          material.transparent = true
          material.opacity = 0.8
          material.depthWrite = false
        }
        this.helper = helper
        this.helperObject = object
        this.update()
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
    const helper = this.helper
    const object = this.helperObject
    if (helper === undefined || object === undefined) {
      return
    }

    object.updateWorldMatrix(true, false)
    helper.box.setFromObject(object)
    // Box3Helper keeps unit geometry even when its box is empty.
    helper.visible = !helper.box.isEmpty()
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
    this.helperObject = undefined
    const materials = Array.isArray(helper.material) ? helper.material : [helper.material]
    runCleanupActions([
      () => helper.removeFromParent(),
      () => helper.geometry.dispose(),
      ...materials.map((material) => () => material.dispose()),
    ])
  }
}
