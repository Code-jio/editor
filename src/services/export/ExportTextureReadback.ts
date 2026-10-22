import * as THREE from 'three'

import { runCleanupActions } from '@/editor/cleanup'

type ReadbackRenderer = Pick<
  THREE.WebGLRenderer,
  | 'capabilities'
  | 'setRenderTarget'
  | 'render'
  | 'readRenderTargetPixels'
  | 'getContext'
  | 'dispose'
  | 'forceContextLoss'
>

interface ExportTextureReadbackOptions {
  createRenderer?: () => ReadbackRenderer
}

/** Owns only export resources; the editor's renderer and source textures are untouched. */
export class ExportTextureReadback {
  private readonly createRenderer: () => ReadbackRenderer
  private readonly readableTextures = new Set<THREE.CanvasTexture>()
  private readonly cache = new WeakMap<THREE.Texture, Map<number, THREE.CanvasTexture>>()
  private renderer: ReadbackRenderer | undefined
  private disposed = false

  constructor(options: ExportTextureReadbackOptions = {}) {
    this.createRenderer = options.createRenderer ?? (() => new THREE.WebGLRenderer({
      antialias: false,
      alpha: true,
      premultipliedAlpha: false,
    }))
  }

  decompress = (texture: THREE.Texture, maxTextureSize = Infinity): THREE.CanvasTexture => {
    if (this.disposed) throw new Error('Export texture readback is already disposed.')
    if (!(texture instanceof THREE.CompressedTexture)) {
      throw new Error('Export texture readback requires a compressed 2D texture.')
    }
    if (texture.premultiplyAlpha) {
      throw new Error('Premultiplied-alpha compressed textures cannot be exported as a standard glTF material.')
    }
    const cached = this.cache.get(texture)?.get(maxTextureSize)
    if (cached !== undefined) return cached

    const { width, height, depth } = texture.image as {
      width: number
      height: number
      depth?: number
    }
    if (
      !Number.isSafeInteger(width) || width <= 0 ||
      !Number.isSafeInteger(height) || height <= 0 ||
      (depth !== undefined && depth !== 1) ||
      (!(maxTextureSize > 0) || Number.isNaN(maxTextureSize))
    ) {
      throw new Error('Compressed texture dimensions are not a supported 2D image.')
    }

    const cleanup: Array<() => void> = []
    let result: THREE.CanvasTexture | undefined
    let failure: unknown
    try {
      const renderer = this.renderer ??= this.createRenderer()
      // Do not silently reduce resolution when the GPU cannot allocate the image.
      const outputWidth = Math.max(1, Math.floor(Math.min(width, maxTextureSize)))
      const outputHeight = Math.max(1, Math.floor(Math.min(height, maxTextureSize)))
      if (Math.max(outputWidth, outputHeight, width, height) > renderer.capabilities.maxTextureSize) {
        throw new Error('Compressed texture exceeds this GPU\'s maximum texture size.')
      }

      // A new source avoids registering GPU listeners or changing source.version on
      // the live model texture, as Texture.clone()/copy() would do.
      const sample = new THREE.CompressedTexture(
        texture.mipmaps,
        width,
        height,
        texture.format,
        texture.type,
        THREE.UVMapping,
        texture.wrapS,
        texture.wrapT,
        texture.magFilter,
        texture.minFilter,
        texture.anisotropy,
        texture.colorSpace,
      )
      sample.internalFormat = texture.internalFormat
      sample.unpackAlignment = texture.unpackAlignment
      sample.generateMipmaps = false
      sample.premultiplyAlpha = texture.premultiplyAlpha
      sample.flipY = false
      sample.needsUpdate = true
      cleanup.unshift(() => sample.dispose())

      const geometry = new THREE.PlaneGeometry(2, 2)
      cleanup.unshift(() => geometry.dispose())
      const material = new THREE.ShaderMaterial({
        uniforms: { sourceTexture: { value: sample } },
        defines: texture.colorSpace === THREE.SRGBColorSpace ? { SOURCE_SRGB: 1 } : {},
        vertexShader: `
          varying vec2 sourceUv;
          void main() {
            sourceUv = uv;
            gl_Position = vec4(position.xy, 0.0, 1.0);
          }
        `,
        fragmentShader: `
          uniform sampler2D sourceTexture;
          varying vec2 sourceUv;
          void main() {
            vec4 pixel = texture2D(sourceTexture, sourceUv);
            #ifdef SOURCE_SRGB
              pixel = sRGBTransferOETF(pixel);
            #endif
            gl_FragColor = pixel;
          }
        `,
        blending: THREE.NoBlending,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      })
      cleanup.unshift(() => {
        material.uniforms.sourceTexture!.value = null
        material.dispose()
      })
      const target = new THREE.WebGLRenderTarget(outputWidth, outputHeight, {
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
        colorSpace: THREE.NoColorSpace,
        depthBuffer: false,
        stencilBuffer: false,
        generateMipmaps: false,
      })
      cleanup.unshift(() => target.dispose())
      const quad = new THREE.Mesh(geometry, material)
      quad.frustumCulled = false
      const scene = new THREE.Scene()
      scene.add(quad)
      renderer.setRenderTarget(target)
      renderer.render(scene, new THREE.Camera())
      const pixels = new Uint8Array(outputWidth * outputHeight * 4)
      renderer.readRenderTargetPixels(target, 0, 0, outputWidth, outputHeight, pixels)
      const context = renderer.getContext()
      if (context.isContextLost() || context.getError() !== context.NO_ERROR) {
        throw new Error('GPU texture readback failed; the exported texture was not generated.')
      }

      const canvas = document.createElement('canvas')
      canvas.width = outputWidth
      canvas.height = outputHeight
      const imageContext = canvas.getContext('2d')
      if (imageContext === null) throw new Error('Canvas image conversion is unavailable.')
      // GPU row zero is the source image's row zero. Putting it directly into the
      // canvas preserves image orientation; GLTFExporter applies flipY afterward.
      imageContext.putImageData(new ImageData(new Uint8ClampedArray(pixels), outputWidth, outputHeight), 0, 0)
      result = new THREE.CanvasTexture(canvas)
      result.name = texture.name
      result.minFilter = texture.minFilter
      result.magFilter = texture.magFilter
      result.wrapS = texture.wrapS
      result.wrapT = texture.wrapT
      result.colorSpace = texture.colorSpace
      result.flipY = texture.flipY
      result.channel = texture.channel
      result.offset.copy(texture.offset)
      result.repeat.copy(texture.repeat)
      result.center.copy(texture.center)
      result.rotation = texture.rotation
      result.matrixAutoUpdate = texture.matrixAutoUpdate
      result.matrix.copy(texture.matrix)
      result.userData = { ...texture.userData, mimeType: 'image/png' }
    } catch (error: unknown) {
      failure = error
    }
    try {
      runCleanupActions(cleanup, 'Export texture GPU cleanup failed.')
    } catch (error: unknown) {
      failure = failure === undefined ? error : new AggregateError([failure, error])
    }
    if (failure !== undefined || result === undefined) {
      result?.dispose()
      try {
        this.disposeRenderer()
      } catch (error: unknown) {
        failure = failure === undefined ? error : new AggregateError([failure, error])
      }
      throw failure ?? new Error('Compressed texture readback produced no image.')
    }
    this.readableTextures.add(result)
    const variants = this.cache.get(texture) ?? new Map<number, THREE.CanvasTexture>()
    variants.set(maxTextureSize, result)
    this.cache.set(texture, variants)
    return result
  }

  private disposeRenderer(): void {
    const renderer = this.renderer
    this.renderer = undefined
    if (renderer === undefined) return
    runCleanupActions([
      () => renderer.dispose(),
      () => renderer.forceContextLoss(),
    ])
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const textures = [...this.readableTextures]
    this.readableTextures.clear()
    runCleanupActions([...textures.flatMap((texture) => [
      () => texture.dispose(),
      () => {
        texture.image.width = 1
        texture.image.height = 1
      },
    ]), () => this.disposeRenderer()])
  }
}
