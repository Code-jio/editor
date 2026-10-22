import { describe, expect, it } from 'vitest'

import { MAX_VIEWPORT_PIXELS, viewportPixelRatio } from '@/editor/viewportResolution'

describe('viewport raster budget', () => {
  it('supersamples ordinary displays while preserving native high-DPI clarity', () => {
    expect(viewportPixelRatio(750, 721, 1)).toBe(1.5)
    expect(viewportPixelRatio(750, 721, 1.25)).toBe(1.5)
    expect(viewportPixelRatio(750, 721, 1.75)).toBe(1.75)
    expect(viewportPixelRatio(750, 721, 2)).toBe(2)
    expect(viewportPixelRatio(750, 721, 4)).toBe(2)
  })

  it('bounds actual buffer pixels and both dimensions on large or unusually wide viewports', () => {
    for (const [width, height, dimensionLimit] of [[7680, 4320, 8192], [16000, 300, 4096], [300, 16000, 4096]]) {
      const ratio = viewportPixelRatio(width!, height!, 3, dimensionLimit!)
      expect(Math.floor(width! * ratio) * Math.floor(height! * ratio)).toBeLessThanOrEqual(MAX_VIEWPORT_PIXELS)
      expect(width! * ratio).toBeLessThanOrEqual(dimensionLimit!)
      expect(height! * ratio).toBeLessThanOrEqual(dimensionLimit!)
      expect(ratio).toBeGreaterThan(0)
    }
  })

  it('recovers from unavailable DPR and rejects hidden or invalid viewport sizes', () => {
    for (const ratio of [NaN, Infinity, 0, -1]) expect(viewportPixelRatio(800, 600, ratio)).toBe(1.5)
    for (const width of [NaN, Infinity, 0, -1]) expect(() => viewportPixelRatio(width, 600, 1)).toThrow(RangeError)
  })
})
