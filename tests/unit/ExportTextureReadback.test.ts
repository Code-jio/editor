import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { ExportTextureReadback } from '@/services/export/ExportTextureReadback'

function texture(): THREE.CompressedTexture {
  return new THREE.CompressedTexture([{ data: new Uint8Array(8), width: 4, height: 4 }], 4, 4)
}

function rendererDouble() {
  const owned = { target: vi.fn(), material: vi.fn(), geometry: vi.fn(), texture: vi.fn() }
  const renderer = {
    capabilities: { maxTextureSize: 4096 } as THREE.WebGLCapabilities,
    setRenderTarget: vi.fn((target: THREE.WebGLRenderTarget | null) => {
      target?.addEventListener('dispose', owned.target)
    }),
    render: vi.fn((scene: THREE.Object3D) => {
      const mesh = scene.children[0] as THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
      mesh.geometry.addEventListener('dispose', owned.geometry)
      mesh.material.addEventListener('dispose', owned.material)
      const sampledTexture = mesh.material.uniforms.sourceTexture!.value as THREE.Texture
      sampledTexture.addEventListener('dispose', owned.texture)
      throw new Error('GPU upload failed')
    }),
    readRenderTargetPixels: vi.fn(),
    getContext: vi.fn(),
    dispose: vi.fn(),
    forceContextLoss: vi.fn(),
  }
  return { renderer, owned }
}

describe('ExportTextureReadback ownership', () => {
  it('releases every temporary GPU resource on render failure without disposing the source', () => {
    const { renderer, owned } = rendererDouble()
    const source = texture()
    const sourceDisposed = vi.fn()
    source.addEventListener('dispose', sourceDisposed)
    const sourceVersion = source.source.version
    const readback = new ExportTextureReadback({ createRenderer: () => renderer })
    expect(() => readback.decompress(source)).toThrow('GPU upload failed')
    for (const dispose of Object.values(owned)) expect(dispose).toHaveBeenCalledOnce()
    expect(renderer.dispose).toHaveBeenCalledOnce()
    expect(renderer.forceContextLoss).toHaveBeenCalledOnce()
    expect(sourceDisposed).not.toHaveBeenCalled()
    expect(source.source.version).toBe(sourceVersion)
    readback.dispose()
    readback.dispose()
    expect(() => readback.decompress(source)).toThrow('already disposed')
  })

  it('continues GPU cleanup and reports both render and disposal errors', () => {
    const { renderer, owned } = rendererDouble()
    renderer.dispose.mockImplementation(() => { throw new Error('dispose failed') })
    const readback = new ExportTextureReadback({ createRenderer: () => renderer })
    let failure: unknown
    try { readback.decompress(texture()) } catch (error: unknown) { failure = error }
    expect(failure).toBeInstanceOf(AggregateError)
    expect((failure as AggregateError).errors.map((error: Error) => error.message)).toEqual(['GPU upload failed', 'dispose failed'])
    for (const dispose of Object.values(owned)) expect(dispose).toHaveBeenCalledOnce()
    expect(renderer.forceContextLoss).toHaveBeenCalledOnce()
    readback.dispose()
  })

  it('rejects impossible dimensions and incompatible alpha before allocating a GPU context', () => {
    const createRenderer = vi.fn()
    const readback = new ExportTextureReadback({ createRenderer })
    const invalid = texture()
    invalid.image.width = 0
    expect(() => readback.decompress(invalid)).toThrow('dimensions')
    expect(() => readback.decompress(texture(), 0)).toThrow('dimensions')
    expect(() => readback.decompress(new THREE.Texture())).toThrow('compressed 2D')
    const premultiplied = texture()
    premultiplied.premultiplyAlpha = true
    expect(() => readback.decompress(premultiplied)).toThrow('Premultiplied-alpha')
    expect(createRenderer).not.toHaveBeenCalled()
  })

  it('fails explicitly instead of silently shrinking textures beyond the GPU limit', () => {
    const { renderer } = rendererDouble()
    renderer.capabilities.maxTextureSize = 2
    const readback = new ExportTextureReadback({ createRenderer: () => renderer })
    expect(() => readback.decompress(texture())).toThrow('maximum texture size')
    expect(renderer.render).not.toHaveBeenCalled()
    expect(renderer.dispose).toHaveBeenCalledOnce()
    expect(renderer.forceContextLoss).toHaveBeenCalledOnce()
  })
})
