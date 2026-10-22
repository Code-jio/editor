import * as THREE from 'three'

export interface PointCloudAppearanceOptions {
  /** True only when the framebuffer used for the viewport actually has samples. */
  readonly multisampled: boolean
}

export interface PointCloudAppearanceLease {
  /** Counts unique materials, rather than point objects sharing a material. */
  readonly appliedCount: number
  readonly skippedCount: number
  dispose(): void
}

type AppearanceMode = 'coverage' | 'blend' | 'discard'
interface MaterialAppearance {
  readonly material: THREE.PointsMaterial
  readonly originalCompile: THREE.Material['onBeforeCompile']
  readonly originalCacheKey: THREE.Material['customProgramCacheKey']
  readonly originalAlphaToCoverage: boolean
  readonly transparent: boolean
  readonly compile: THREE.Material['onBeforeCompile']
  readonly cacheKey: THREE.Material['customProgramCacheKey']
  readonly leases: Set<PointCloudAppearanceOptions>
  mode: AppearanceMode
  appliedAlphaToCoverage: boolean
}

// A material may be shared by multiple imported models. Removing one model must
// not undo the viewport decoration still owned by another model.
const appearances = new WeakMap<THREE.PointsMaterial, MaterialAppearance>()
const fragmentAnchor = '#include <opaque_fragment>'

function owned(appearance: MaterialAppearance): boolean {
  return appearance.material.onBeforeCompile === appearance.compile &&
    appearance.material.customProgramCacheKey === appearance.cacheKey
}

function updateMode(appearance: MaterialAppearance): void {
  const mode: AppearanceMode = appearance.transparent ? 'blend'
    : [...appearance.leases].every((lease) => lease.multisampled) ? 'coverage' : 'discard'
  const alphaToCoverage = mode === 'coverage'
  if (mode === appearance.mode && alphaToCoverage === appearance.appliedAlphaToCoverage) return
  appearance.mode = mode
  appearance.appliedAlphaToCoverage = alphaToCoverage
  appearance.material.alphaToCoverage = alphaToCoverage
  appearance.material.needsUpdate = true
}

function fragmentMask(mode: AppearanceMode, originalAlphaToCoverage: boolean): string {
  if (mode === 'discard') {
    // On a single-sample opaque framebuffer, alpha cannot produce a soft edge.
    // Keep the original opaque blending semantics; viewport supersampling can
    // smooth this circular boundary without changing exported alphaMode.
    return `
      vec2 editorPointPosition = gl_PointCoord * 2.0 - 1.0;
      if ( dot( editorPointPosition, editorPointPosition ) >= 1.0 ) discard;
      ${fragmentAnchor}
    `
  }
  return `
    vec2 editorPointPosition = gl_PointCoord * 2.0 - 1.0;
    float editorPointRadius = length( editorPointPosition );
    float editorPointFeather = max( fwidth( editorPointRadius ), 0.0001 );
    float editorPointCoverage = 1.0 - smoothstep( 1.0 - editorPointFeather, 1.0, editorPointRadius );
    if ( editorPointCoverage <= 0.0 ) discard;
    ${mode === 'coverage' && !originalAlphaToCoverage ? 'diffuseColor.a = editorPointCoverage;' : 'diffuseColor.a *= editorPointCoverage;'}
    ${fragmentAnchor}
  `
}

function canDecorate(material: THREE.Material): material is THREE.PointsMaterial {
  return (material as THREE.PointsMaterial).isPointsMaterial === true &&
    (material as THREE.PointsMaterial).map === null &&
    (material as THREE.PointsMaterial).alphaMap === null &&
    material.onBeforeCompile === THREE.Material.prototype.onBeforeCompile &&
    material.customProgramCacheKey === THREE.Material.prototype.customProgramCacheKey &&
    material.blending === THREE.NormalBlending &&
    material.alphaTest === 0 && !material.alphaHash
}

function restoreAppearance(appearance: MaterialAppearance): void {
  const material = appearance.material
  const errors: unknown[] = []
  const actions = [
    () => { if (material.onBeforeCompile === appearance.compile) material.onBeforeCompile = appearance.originalCompile },
    () => { if (material.customProgramCacheKey === appearance.cacheKey) material.customProgramCacheKey = appearance.originalCacheKey },
    () => {
      if (material.alphaToCoverage === appearance.appliedAlphaToCoverage && material.alphaToCoverage !== appearance.originalAlphaToCoverage) {
        material.alphaToCoverage = appearance.originalAlphaToCoverage
      }
    },
    () => { material.needsUpdate = true },
  ]
  for (const action of actions) {
    try { action() } catch (error) { errors.push(error) }
  }
  appearances.delete(material)
  if (errors.length > 0) throw new AggregateError(errors, 'Point appearance restoration failed.')
}

function releaseAppearances(installed: readonly MaterialAppearance[], lease: PointCloudAppearanceOptions): void {
  const errors: unknown[] = []
  for (const appearance of installed) {
    appearance.leases.delete(lease)
    try {
      if (appearance.leases.size === 0) restoreAppearance(appearance)
      else if (owned(appearance)) updateMode(appearance)
    } catch (error) { errors.push(error) }
  }
  if (errors.length > 0) throw new AggregateError(errors, 'Point appearance lease cleanup failed.')
}

function createAppearance(material: THREE.PointsMaterial): MaterialAppearance {
  const originalCompile = material.onBeforeCompile
  const originalCacheKey = material.customProgramCacheKey
  const appearance: MaterialAppearance = {
    material, originalCompile, originalCacheKey,
    originalAlphaToCoverage: material.alphaToCoverage,
    transparent: material.transparent,
    leases: new Set(), mode: 'discard', appliedAlphaToCoverage: material.alphaToCoverage,
    compile(shader, renderer) {
      originalCompile.call(this, shader, renderer)
      if (!shader.fragmentShader.includes(fragmentAnchor)) {
        throw new Error('The Three.js points shader no longer contains the expected output stage.')
      }
      shader.fragmentShader = shader.fragmentShader.replace(fragmentAnchor, fragmentMask(appearance.mode, appearance.originalAlphaToCoverage))
    },
    cacheKey() {
      return `editor-round-points-v1:${appearance.mode}:${appearance.originalAlphaToCoverage ? 'source-coverage' : 'source-opaque'}`
    },
  }
  appearances.set(material, appearance)
  try {
    material.onBeforeCompile = appearance.compile
    material.customProgramCacheKey = appearance.cacheKey
    material.needsUpdate = true
  } catch (error) {
    try { restoreAppearance(appearance) } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Point appearance installation and rollback failed.', { cause: cleanupError })
    }
    throw error
  }
  return appearance
}

/**
 * Installs a viewport-only round-point shader. No textures, geometry, userData,
 * opacity, transparency or blending settings are created or rewritten. GLB
 * exporters ignore onBeforeCompile and alphaToCoverage.
 *
 * Existing textured/custom-shader/alpha-tested points are deliberately skipped.
 * Dispose before releasing model resources. Reinstall if source material
 * settings or framebuffer capabilities change. Concurrent leases conservatively
 * use the non-MSAA path if any owner reports a single-sample framebuffer.
 */
export function installPointCloudAppearance(
  root: THREE.Object3D,
  options: PointCloudAppearanceOptions,
): PointCloudAppearanceLease {
  const pointMaterials = new Set<THREE.Material>()
  const otherMaterials = new Set<THREE.Material>()
  const pending = [root]
  const visited = new Set<THREE.Object3D>()
  while (pending.length > 0) {
    const object = pending.pop()!
    if (visited.has(object)) continue
    visited.add(object)
    for (let index = object.children.length - 1; index >= 0; index -= 1) pending.push(object.children[index]!)
    const renderable = object as THREE.Points | THREE.Mesh
    const source = renderable.material
    if (source === undefined) continue
    const target = (object as THREE.Points).isPoints === true ? pointMaterials : otherMaterials
    for (const material of Array.isArray(source) ? source : [source]) target.add(material)
  }
  const installed: MaterialAppearance[] = []
  const leaseOptions = { multisampled: options.multisampled }
  let skippedCount = 0
  try {
    for (const material of pointMaterials) {
      const existing = appearances.get(material as THREE.PointsMaterial)
      if (otherMaterials.has(material) ||
        (existing === undefined ? !canDecorate(material) : !owned(existing))) {
        skippedCount += 1
        continue
      }
      const appearance = existing ?? createAppearance(material as THREE.PointsMaterial)
      appearance.leases.add(leaseOptions)
      installed.push(appearance)
      updateMode(appearance)
    }
  } catch (error) {
    try { releaseAppearances(installed, leaseOptions) } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Point appearance installation and rollback failed.', { cause: cleanupError })
    }
    throw error
  }
  let disposed = false
  return {
    appliedCount: installed.length,
    skippedCount,
    dispose() {
      if (disposed) return
      disposed = true
      releaseAppearances(installed, leaseOptions)
    },
  }
}
