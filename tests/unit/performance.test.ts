import { describe, expect, it } from 'vitest'

import { PERFORMANCE_THRESHOLDS } from '@/config/performance'

describe('performance thresholds', () => {
  it('defines the approved model and batch thresholds', () => {
    expect(PERFORMANCE_THRESHOLDS).toEqual({
      batchBytes: 100 * 1024 * 1024,
      nodeCount: 2_000,
      triangleCount: 500_000,
      textureDimension: 4_096,
      virtualTreeNodeCount: 3_000,
    })
  })

  it('prevents accidental threshold mutation at runtime', () => {
    expect(Object.isFrozen(PERFORMANCE_THRESHOLDS)).toBe(true)
  })
})
