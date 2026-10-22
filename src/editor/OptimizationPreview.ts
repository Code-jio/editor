import * as THREE from 'three'

import { runCleanupActions } from '@/editor/cleanup'
import type { RendererPort } from '@/editor/EditorEngine'

export type OptimizationView = 'original' | 'result' | 'split'
export type OptimizationDisplay = 'material' | 'wireframe' | 'vertices'

interface DisplayLease { root: THREE.Object3D; dispose(): void }

function displayClone(source: THREE.Object3D, display: OptimizationDisplay): DisplayLease {
  const materials = new Set<THREE.Material>()
  const geometries = new Set<THREE.BufferGeometry>()
  const disposeOwned = (): void => runCleanupActions([
    ...[...materials].map(material => () => material.dispose()),
    ...[...geometries].map(geometry => () => geometry.dispose()),
  ])
  const make = (object: THREE.Object3D): THREE.Object3D => {
    const renderable = object as THREE.Mesh
    let result: THREE.Object3D
    if (renderable.geometry && display === 'vertices') {
      if ((object as THREE.InstancedMesh).isInstancedMesh) throw new Error('实例网格暂不支持顶点预览，请使用材质或线框视图。')
      let geometry = renderable.geometry
      if ((object as THREE.SkinnedMesh).isSkinnedMesh || renderable.morphTargetInfluences?.some(weight => weight !== 0)) {
        // getVertexPosition evaluates current morph weights and skinning without rewriting source buffers.
        const position = geometry.getAttribute('position'), vertex = new THREE.Vector3()
        if (position) {
          geometry = new THREE.BufferGeometry()
          geometries.add(geometry)
          const baked = new Float32Array(position.count * 3)
          for (let index = 0; index < position.count; index++) {
            renderable.getVertexPosition(index, vertex)
            vertex.toArray(baked, index * 3)
          }
          geometry.setAttribute('position', new THREE.BufferAttribute(baked, 3))
          const color = renderable.geometry.getAttribute('color')
          if (color) geometry.setAttribute('color', color.clone())
        }
      }
      const material = new THREE.PointsMaterial({ color: 0xffbd68, size: 3, sizeAttenuation: false, vertexColors: !!renderable.geometry.getAttribute('color') })
      materials.add(material)
      result = new THREE.Points(geometry, material)
      result.name = object.name
      result.position.copy(object.position); result.quaternion.copy(object.quaternion); result.scale.copy(object.scale)
      result.matrix.copy(object.matrix); result.matrixAutoUpdate = object.matrixAutoUpdate
      result.visible = object.visible
    } else {
      result = object.clone(false)
      if (renderable.material) {
        const copy = (material: THREE.Material): THREE.Material => {
          const clone = material.clone()
          if (renderable.isMesh) (clone as THREE.MeshStandardMaterial).wireframe = true
          materials.add(clone)
          return clone
        }
        ;(result as THREE.Mesh).material = Array.isArray(renderable.material) ? renderable.material.map(copy) : copy(renderable.material)
      }
    }
    return result
  }
  try {
    const root = make(source), pending: [THREE.Object3D, THREE.Object3D][] = [[source, root]]
    while (pending.length) {
      const [original, clone] = pending.pop()!
      for (const child of original.children) {
        const copy = make(child)
        clone.add(copy)
        pending.push([child, copy])
      }
    }
    return { root, dispose: () => runCleanupActions([() => root.removeFromParent(), disposeOwned]) }
  } catch (error) {
    disposeOwned()
    throw error
  }
}

/** Render-only stage. It never registers preview objects or changes source resources. */
export class OptimizationPreview {
  readonly layer = new THREE.Group()
  private view: OptimizationView = 'result'
  private display: OptimizationDisplay = 'material'
  private originalDisplay: DisplayLease | undefined
  private resultDisplay: DisplayLease | undefined

  constructor(readonly original: THREE.Object3D, readonly result: THREE.Object3D) {
    this.layer.name = 'editor-optimization-preview'
    this.layer.add(result)
    this.layer.visible = false
  }

  setView(view: OptimizationView, display: OptimizationDisplay): void {
    if (display !== this.display) {
      let original: DisplayLease | undefined, result: DisplayLease | undefined
      if (display !== 'material') {
        try {
          original = displayClone(this.original, display)
          result = displayClone(this.result, display)
        } catch (error) {
          runCleanupActions([() => original?.dispose(), () => result?.dispose()])
          throw error
        }
      }
      this.clearDisplays()
      this.originalDisplay = original; this.resultDisplay = result
      if (original && result) this.layer.add(original.root, result.root)
    }
    this.view = view
    this.display = display
  }

  render(renderer: RendererPort, scene: THREE.Scene, camera: THREE.PerspectiveCamera, width: number, height: number, helpers: THREE.Object3D): void {
    const originalVisible = this.original.visible, resultVisible = this.result.visible, helperVisible = helpers.visible, aspect = camera.aspect
    const renderSide = (side: 'original' | 'result'): void => {
      this.original.visible = side === 'original' && this.display === 'material' && originalVisible
      this.layer.visible = side === 'result' || this.display !== 'material'
      this.result.visible = side === 'result' && this.display === 'material'
      if (this.originalDisplay) this.originalDisplay.root.visible = side === 'original' && originalVisible
      if (this.resultDisplay) this.resultDisplay.root.visible = side === 'result'
      scene.updateMatrixWorld(true)
      renderer.render(scene, camera)
    }
    try {
      helpers.visible = false
      if (this.view === 'split' && renderer.setViewport && renderer.setScissor && renderer.setScissorTest) {
        const half = Math.floor(width / 2)
        renderer.setScissorTest(true)
        camera.aspect = half / Math.max(height, 1)
        camera.updateProjectionMatrix()
        renderer.setViewport(0, 0, half, height); renderer.setScissor(0, 0, half, height)
        renderSide('original')
        camera.aspect = (width - half) / Math.max(height, 1)
        camera.updateProjectionMatrix()
        renderer.setViewport(half, 0, width - half, height); renderer.setScissor(half, 0, width - half, height)
        renderSide('result')
      } else renderSide(this.view === 'original' ? 'original' : 'result')
    } finally {
      renderer.setScissorTest?.(false)
      renderer.setViewport?.(0, 0, width, height)
      camera.aspect = aspect
      camera.updateProjectionMatrix()
      this.original.visible = originalVisible
      this.result.visible = resultVisible
      helpers.visible = helperVisible
      this.layer.visible = false
    }
  }

  private clearDisplays(): void {
    const original = this.originalDisplay, result = this.resultDisplay
    this.originalDisplay = undefined; this.resultDisplay = undefined
    runCleanupActions([() => original?.dispose(), () => result?.dispose()])
  }

  dispose(): void {
    runCleanupActions([() => this.clearDisplays(), () => {
      // Applying transfers the result into the committed layer before preview cleanup.
      if (this.result.parent === this.layer) this.result.removeFromParent()
    }, () => this.layer.removeFromParent()])
  }
}
