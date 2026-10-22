import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import basisJsUrl from 'three/examples/jsm/libs/basis/basis_transcoder.js?url'
import basisWasmUrl from 'three/examples/jsm/libs/basis/basis_transcoder.wasm?url'
import { describe, expect, it, vi } from 'vitest'

import fixtureUrl from '../fixtures/generated/compressed/ktx2.glb?url'
import { ExportTextureReadback } from '@/services/export/ExportTextureReadback'
import { ExportGenerationError, GlbExportService } from '@/services/export/GlbExportService'
import type { BatchId, ExportModelSource, ModelId, ModelView } from '@/types/editor'

function sourceFor(root: THREE.Object3D): ExportModelSource {
  const model: ModelView = {
    modelId: 'ktx-export' as ModelId,
    instanceOrdinal: 1,
    source: {
      batchId: 'ktx-export' as BatchId,
      fileName: 'ktx2.glb',
      virtualPath: 'ktx2.glb',
      format: 'glb',
      byteLength: 1892,
    },
    root,
    animations: [],
    statistics: {
      nodeCount: 2,
      meshCount: 1,
      triangleCount: 1,
      pointCount: 0,
      materialCount: 1,
      textureCount: 1,
      animationCount: 0,
    },
    warnings: [],
    contentRevision: 1,
    exportedRevision: 0,
  }
  return { listModels: () => [model], getModel: () => model }
}

function readPixels(image: CanvasImageSource & { width: number; height: number }): number[] {
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  const context = canvas.getContext('2d')!
  context.drawImage(image, 0, 0)
  return [...context.getImageData(0, 0, image.width, image.height).data]
}

function compressedRgba(pixels: number[], width: number, height: number): THREE.CompressedTexture {
  // KTX2Loader also uses a CompressedTexture with RGBA pixels when no GPU codec
  // is available. This exercises exact midtones/alpha without a lossy encoder.
  const texture = new THREE.CompressedTexture(
    [{ data: new Uint8Array(pixels), width, height }], width, height,
    THREE.RGBAFormat as unknown as THREE.CompressedPixelFormat,
  )
  texture.colorSpace = THREE.SRGBColorSpace
  texture.minFilter = THREE.NearestFilter
  texture.magFilter = THREE.NearestFilter
  texture.needsUpdate = true
  return texture
}

describe('compressed texture GLB export on a real GPU', () => {
  it('decodes owned KTX2, exports PNG, and reimports all checker pixels plus edited metadata', async () => {
    const renderer = new THREE.WebGLRenderer()
    const manager = new THREE.LoadingManager().setURLModifier((url) => {
      if (url.endsWith('basis_transcoder.js')) return basisJsUrl
      if (url.endsWith('basis_transcoder.wasm')) return basisWasmUrl
      return url
    })
    const ktx = new KTX2Loader(manager).detectSupport(renderer)
    let scene: THREE.Group | undefined
    let reloaded: THREE.Group | undefined
    try {
      const data = await (await fetch(fixtureUrl)).arrayBuffer()
      scene = (await new GLTFLoader().setKTX2Loader(ktx).parseAsync(data, '')).scene
      const mesh = scene.getObjectByName('CompressedTriangle') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
      const texture = mesh.material.map as THREE.CompressedTexture
      expect(texture.isCompressedTexture).toBe(true)
      expect(texture.image.width).toBe(8)
      mesh.userData.reviewed = '已核对'
      const original = {
        texture,
        version: texture.version,
        sourceVersion: texture.source.version,
        flipY: texture.flipY,
        colorSpace: texture.colorSpace,
        pixels: [...texture.mipmaps[0]!.data],
      }
      const artifact = await new GlbExportService(sourceFor(scene)).export({
        scope: { kind: 'all' },
        token: { workspaceGeneration: 1, operationId: 'ktx-roundtrip' },
      })
      const view = new DataView(artifact.data)
      const document = JSON.parse(new TextDecoder().decode(new Uint8Array(artifact.data, 20, view.getUint32(12, true)))) as {
        images: Array<{ mimeType: string }>
        extensionsRequired?: string[]
      }
      expect(document.images).toHaveLength(1)
      expect(document.images[0]!.mimeType).toBe('image/png')
      expect(document.extensionsRequired ?? []).not.toContain('KHR_texture_basisu')
      reloaded = (await new GLTFLoader().parseAsync(artifact.data, '')).scene
      const exportedMesh = reloaded.getObjectByName('CompressedTriangle') as typeof mesh
      expect(exportedMesh.userData).toMatchObject({ codec: 'ktx2', editable: true, reviewed: '已核对' })
      const exportedTexture = exportedMesh.material.map!
      const exportedImage = exportedTexture.image as ImageBitmap
      expect(exportedImage.width).toBe(8)
      expect(exportedImage.height).toBe(8)
      expect(exportedTexture.colorSpace).toBe(THREE.SRGBColorSpace)
      const pixels = readPixels(exportedImage)
      for (let y = 0; y < 8; y += 1) {
        for (let x = 0; x < 8; x += 1) {
          const expected = Math.floor(x / 4) === Math.floor(y / 4) ? [255, 0, 0, 255] : [0, 255, 0, 255]
          expect(pixels.slice((y * 8 + x) * 4, (y * 8 + x + 1) * 4)).toEqual(expected)
        }
      }
      expect(mesh.material.map).toBe(original.texture)
      expect(texture.version).toBe(original.version)
      expect(texture.source.version).toBe(original.sourceVersion)
      expect(texture.flipY).toBe(original.flipY)
      expect(texture.colorSpace).toBe(original.colorSpace)
      expect([...texture.mipmaps[0]!.data]).toEqual(original.pixels)
    } finally {
      ktx.dispose()
      for (const root of [scene, reloaded]) {
        root?.traverse((object) => {
          if (object instanceof THREE.Mesh) {
            object.geometry.dispose()
            const material = object.material as THREE.MeshStandardMaterial
            material.map?.dispose()
            material.dispose()
          }
        })
      }
      renderer.dispose()
      renderer.forceContextLoss()
    }
  })

  it('preserves asymmetric row order, sRGB midtones, and alpha without blending', () => {
    const expected = [64, 128, 192, 255, 255, 0, 0, 128, 0, 255, 0, 64, 192, 128, 64, 255]
    const texture = compressedRgba(expected, 2, 2)
    const readback = new ExportTextureReadback()
    try {
      const readable = readback.decompress(texture)
      const pixels = readPixels(readable.image)
      expect(pixels).toHaveLength(expected.length)
      pixels.forEach((channel, index) => expect(Math.abs(channel - expected[index]!)).toBeLessThanOrEqual(1))
      expect(readable.flipY).toBe(false)
      expect(readback.decompress(texture)).toBe(readable)
    } finally {
      readback.dispose()
      texture.dispose()
    }
  })

  it('disposes the converted texture when a later exporter stage fails', async () => {
    const texture = compressedRgba([64, 128, 192, 255], 1, 1)
    const material = new THREE.MeshStandardMaterial({ map: texture })
    const root = new THREE.Mesh(new THREE.PlaneGeometry(), material)
    const readableDisposed = vi.fn()
    const sourceDisposed = vi.fn()
    texture.addEventListener('dispose', sourceDisposed)
    const exporter = new GLTFExporter().register(() => ({
      name: 'TEST_fail_after_texture_readback',
      writeTexture(readable: THREE.Texture) {
        readable.addEventListener('dispose', readableDisposed)
        throw new Error('Later exporter stage failed')
      },
    }))
    try {
      await expect(new GlbExportService(sourceFor(root), { exporterFactory: () => exporter }).export({
        scope: { kind: 'all' },
        token: { workspaceGeneration: 1, operationId: 'ktx-error' },
      })).rejects.toBeInstanceOf(ExportGenerationError)
      expect(readableDisposed).toHaveBeenCalledOnce()
      expect(sourceDisposed).not.toHaveBeenCalled()
      expect(exporter.textureUtils).toBeNull()
      expect(material.map).toBe(texture)
    } finally {
      root.geometry.dispose()
      material.dispose()
      texture.dispose()
    }
  })
})
