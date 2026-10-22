const MIN_RENDER_SCALE = 1.5
const MAX_RENDER_SCALE = 2
export const MAX_VIEWPORT_PIXELS = 8_000_000
export const DEFAULT_MAX_VIEWPORT_DIMENSION = 8192

/** Resolve CSS-to-buffer scale without multiplying high-DPI and supersampling. */
export function viewportPixelRatio(
  width: number,
  height: number,
  devicePixelRatio: number,
  maxDimension = DEFAULT_MAX_VIEWPORT_DIMENSION,
): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new RangeError('Viewport dimensions must be finite and positive.')
  }
  const nativeRatio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
    ? devicePixelRatio : 1
  const dimensionLimit = Number.isFinite(maxDimension) && maxDimension > 0
    ? maxDimension : DEFAULT_MAX_VIEWPORT_DIMENSION
  return Math.min(
    Math.max(nativeRatio, MIN_RENDER_SCALE),
    MAX_RENDER_SCALE,
    Math.sqrt(MAX_VIEWPORT_PIXELS / width / height),
    dimensionLimit / width,
    dimensionLimit / height,
  )
}
