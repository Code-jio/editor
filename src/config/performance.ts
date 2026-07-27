export const PERFORMANCE_THRESHOLDS = Object.freeze({
  batchBytes: 100 * 1024 * 1024,
  nodeCount: 2_000,
  triangleCount: 500_000,
  textureDimension: 4_096,
  virtualTreeNodeCount: 3_000,
} as const)

export const MAX_BATCH_BYTES = PERFORMANCE_THRESHOLDS.batchBytes
export const MAX_NODE_COUNT = PERFORMANCE_THRESHOLDS.nodeCount
export const MAX_TRIANGLE_COUNT = PERFORMANCE_THRESHOLDS.triangleCount
export const MAX_TEXTURE_DIMENSION = PERFORMANCE_THRESHOLDS.textureDimension
export const VIRTUAL_TREE_NODE_COUNT =
  PERFORMANCE_THRESHOLDS.virtualTreeNodeCount
