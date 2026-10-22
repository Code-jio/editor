import * as THREE from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { describe, expect, it } from 'vitest'

import { installPointCloudAppearance } from '@/editor/pointCloudAppearance'

function renderingHarness(samples: number, transparent = false) {
  const renderer = new THREE.WebGLRenderer({ antialias: true })
  renderer.setPixelRatio(1)
  renderer.setSize(64, 64, false)
  renderer.setClearColor(0x000000, 1)
  const errors: string[] = []
  renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
    errors.push([gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment)].join('\n'))
  }
  const target = new THREE.WebGLRenderTarget(64, 64, {
    samples, type: THREE.UnsignedByteType, format: THREE.RGBAFormat,
  })
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3))
  if (transparent) geometry.setAttribute('color', new THREE.Float32BufferAttribute([1, 0, 0, 0.5], 4))
  const material = new THREE.PointsMaterial({
    size: 32, sizeAttenuation: false, color: transparent ? 0xffffff : 0xff0000,
    transparent, opacity: transparent ? 0.5 : 1, vertexColors: transparent, toneMapped: false,
  })
  const points = new THREE.Points(geometry, material)
  points.userData = { assetId: 'appearance-roundtrip', pointCloud: { pointCount: 1 } }
  const scene = new THREE.Scene().add(points)
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
  camera.position.z = 2
  const pixels = new Uint8Array(64 * 64 * 4)
  return {
    renderer, target, geometry, material, points, errors,
    render() {
      renderer.setRenderTarget(target)
      renderer.render(scene, camera)
      const gl = renderer.getContext()
      const actualSamples = Number(gl.getParameter(gl.SAMPLES))
      renderer.setRenderTarget(null)
      renderer.readRenderTargetPixels(target, 0, 0, 64, 64, pixels)
      expect(errors).toEqual([])
      expect(gl.getError()).toBe(gl.NO_ERROR)
      return { pixels: [...pixels], actualSamples, red: (x: number, y: number) => pixels[(y * 64 + x) * 4]! }
    },
    dispose() {
      geometry.dispose()
      material.dispose()
      target.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
    },
  }
}

describe('round point display on real WebGL', () => {
  it('compiles an MSAA coverage shader, removes square corners and produces fractional edge coverage', () => {
    const harness = renderingHarness(4)
    const lease = installPointCloudAppearance(harness.points, { multisampled: true })
    try {
      const result = harness.render()
      expect(result.actualSamples).toBeGreaterThan(1)
      expect(result.red(32, 32)).toBe(255)
      expect(result.red(18, 18)).toBe(0)
      const reds = result.pixels.filter((_value, index) => index % 4 === 0)
      expect(reds.some((value) => value > 0 && value < 255)).toBe(true)
      expect(reds.filter((value) => value > 0).length).toBeLessThan(32 * 32)
      lease.dispose()
      expect(harness.render().red(18, 18)).toBe(255)
    } finally { lease.dispose(); harness.dispose() }
  })

  it('uses a circular opaque fallback on single-sample targets and restores the square source shader', () => {
    const harness = renderingHarness(0)
    const lease = installPointCloudAppearance(harness.points, { multisampled: false })
    try {
      const result = harness.render()
      expect(result.actualSamples).toBe(0)
      expect(result.red(32, 32)).toBe(255)
      expect(result.red(18, 18)).toBe(0)
      const reds = result.pixels.filter((_value, index) => index % 4 === 0)
      expect(reds.every((value) => value === 0 || value === 255)).toBe(true)
      expect(harness.material.transparent).toBe(false)
      expect(harness.material.alphaToCoverage).toBe(false)
      lease.dispose()
      expect(harness.render().red(18, 18)).toBe(255)
    } finally { lease.dispose(); harness.dispose() }
  })

  it('keeps OPAQUE points visible when source opacity and vertex alpha are zero', () => {
    const harness = renderingHarness(4)
    harness.material.opacity = 0
    harness.material.vertexColors = true
    harness.geometry.setAttribute('color', new THREE.Float32BufferAttribute([1, 0, 0, 0], 4))
    expect(harness.render().red(32, 32)).toBe(255)
    const lease = installPointCloudAppearance(harness.points, { multisampled: true })
    try {
      const result = harness.render()
      expect(result.actualSamples).toBeGreaterThan(1)
      expect(result.red(32, 32)).toBe(255)
      expect(result.red(18, 18)).toBe(0)
      expect(harness.material.transparent).toBe(false)
      expect(harness.material.opacity).toBe(0)
      expect(harness.geometry.getAttribute('color').getW(0)).toBe(0)
    } finally { lease.dispose(); harness.dispose() }
  })

  it.each([0, 4])('preserves RGBA alpha × opacity without double coverage at %i samples', (samples) => {
    const harness = renderingHarness(samples, true)
    const lease = installPointCloudAppearance(harness.points, { multisampled: samples > 0 })
    try {
      const result = harness.render()
      expect(result.actualSamples).toBe(samples)
      // 0.5 vertex alpha × 0.5 material opacity over a black framebuffer.
      expect(result.red(32, 32)).toBeGreaterThanOrEqual(63)
      expect(result.red(32, 32)).toBeLessThanOrEqual(65)
      expect(result.red(18, 18)).toBe(0)
      expect(result.pixels.some((value, index) => index % 4 === 0 && value > 0 && value < 60)).toBe(true)
      expect(harness.material.transparent).toBe(true)
      expect(harness.material.opacity).toBe(0.5)
      expect(harness.material.alphaToCoverage).toBe(false)
    } finally { lease.dispose(); harness.dispose() }
  })

  it.each([false, true])('leaves GLB bytes, alphaMode and business data unchanged for transparent=%s', async (transparent) => {
    const harness = renderingHarness(4, transparent)
    let lease: ReturnType<typeof installPointCloudAppearance> | undefined
    try {
      const before = await new GLTFExporter().parseAsync(harness.points, { binary: true }) as ArrayBuffer
      const originalUserData = harness.points.userData
      const positions = harness.geometry.getAttribute('position')
      lease = installPointCloudAppearance(harness.points, { multisampled: true })
      harness.render()
      const after = await new GLTFExporter().parseAsync(harness.points, { binary: true }) as ArrayBuffer
      expect(new Uint8Array(after)).toEqual(new Uint8Array(before))
      expect(harness.points.userData).toBe(originalUserData)
      expect(harness.geometry.getAttribute('position')).toBe(positions)
      const view = new DataView(after)
      const json = JSON.parse(new TextDecoder().decode(new Uint8Array(after, 20, view.getUint32(12, true))))
      expect(json.materials[0].alphaMode).toBe(transparent ? 'BLEND' : undefined)
      expect(json.nodes.find((node: { extras?: { assetId?: string } }) => node.extras?.assetId === 'appearance-roundtrip')).toBeDefined()
    } finally { lease?.dispose(); harness.dispose() }
  })
})
