import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import {
  MAX_NODE_COUNT,
  MAX_TEXTURE_DIMENSION,
  MAX_TRIANGLE_COUNT,
} from '@/config/performance'
import {
  analyzeModel,
  collectModelResources,
} from '@/utils/modelStatistics'

function nonIndexedGeometry(triangleCount: number): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  const position = new THREE.BufferAttribute(new Float32Array(9), 3)
  Object.defineProperty(position, 'count', {
    configurable: true,
    value: triangleCount * 3,
  })
  geometry.setAttribute('position', position)
  return geometry
}

function chain(nodeCount: number): THREE.Object3D {
  const root = new THREE.Group()
  let parent = root
  for (let index = 1; index < nodeCount; index += 1) {
    const child = new THREE.Group()
    parent.add(child)
    parent = child
  }
  return root
}

describe('modelStatistics', () => {
  it('iteratively counts nodes, indexed and non-indexed triangles, animations, and unique resources', () => {
    const root = new THREE.Group()
    const sharedTexture = new THREE.Texture()
    sharedTexture.image = { width: 2, height: 2 }
    const sharedMaterial = new THREE.MeshBasicMaterial({
      map: sharedTexture,
    })
    const secondMaterial = new THREE.MeshStandardMaterial({
      emissiveMap: sharedTexture,
    })
    const indexed = new THREE.BufferGeometry()
    indexed.setIndex([0, 1, 2, 0, 2, 3])
    indexed.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(12), 3),
    )
    const firstMesh = new THREE.Mesh(indexed, [
      sharedMaterial,
      secondMaterial,
      sharedMaterial,
    ])
    const secondMesh = new THREE.Mesh(
      nonIndexedGeometry(3),
      sharedMaterial,
    )
    const skinned = new THREE.SkinnedMesh(
      nonIndexedGeometry(1),
      sharedMaterial,
    )
    skinned.bind(new THREE.Skeleton([new THREE.Bone()]))
    root.add(firstMesh, secondMesh, skinned)

    const analysis = analyzeModel(root, [
      new THREE.AnimationClip('first', 1),
      new THREE.AnimationClip('second', 1),
    ])

    expect(analysis.statistics).toEqual({
      nodeCount: 4,
      meshCount: 3,
      triangleCount: 6,
      pointCount: 0,
      materialCount: 2,
      textureCount: 1,
      animationCount: 2,
    })
    expect(analysis.resources.geometries).toEqual(
      new Set([indexed, secondMesh.geometry, skinned.geometry]),
    )
    expect(analysis.resources.materials).toEqual(
      new Set([sharedMaterial, secondMaterial]),
    )
    expect(analysis.resources.textures).toEqual(
      new Set([sharedTexture]),
    )
    expect(analysis.resources.skeletons).toEqual(
      new Set([skinned.skeleton]),
    )
    expect(analysis.warnings).toEqual([])
  })

  it('handles a 10,000-node deep hierarchy without recursive stack overflow', () => {
    expect(analyzeModel(chain(10_000), []).statistics.nodeCount).toBe(
      10_000,
    )
  })

  it('continues collecting sibling resources when one object resource getter throws', () => {
    const root = new THREE.Group()
    const hostile = new THREE.Object3D() as THREE.Object3D & {
      isMesh: boolean
    }
    hostile.isMesh = true
    Object.defineProperty(hostile, 'geometry', {
      configurable: true,
      get() {
        throw new Error('hostile geometry getter')
      },
    })
    Object.defineProperty(hostile, 'material', {
      configurable: true,
      get() {
        throw new Error('hostile material getter')
      },
    })
    const siblingGeometry = nonIndexedGeometry(1)
    const siblingMaterial = new THREE.MeshBasicMaterial()
    root.add(
      hostile,
      new THREE.Mesh(siblingGeometry, siblingMaterial),
    )

    const resources = collectModelResources(root)

    expect(resources.geometries).toEqual(new Set([siblingGeometry]))
    expect(resources.materials).toEqual(new Set([siblingMaterial]))
  })

  it('collects disposable geometry and materials from lines, points, and sprites without counting them as triangle meshes', () => {
    const root = new THREE.Group()
    const texture = new THREE.Texture()
    const lineGeometry = nonIndexedGeometry(1)
    const pointGeometry = nonIndexedGeometry(1)
    const lineMaterial = new THREE.LineBasicMaterial()
    const pointMaterial = new THREE.PointsMaterial({ map: texture })
    const spriteMaterial = new THREE.SpriteMaterial({ map: texture })
    root.add(
      new THREE.Line(lineGeometry, lineMaterial),
      new THREE.Points(pointGeometry, pointMaterial),
      new THREE.Sprite(spriteMaterial),
    )

    const analysis = analyzeModel(root, [])

    expect(analysis.statistics).toMatchObject({
      nodeCount: 4,
      meshCount: 0,
      triangleCount: 0,
      pointCount: 3,
      materialCount: 3,
      textureCount: 1,
    })
    expect(analysis.resources.geometries).toEqual(
      new Set([lineGeometry, pointGeometry]),
    )
    expect(analysis.resources.materials).toEqual(
      new Set([lineMaterial, pointMaterial, spriteMaterial]),
    )
  })

  it('warns only after the configured node and triangle limits', () => {
    const atNodeLimit = analyzeModel(chain(MAX_NODE_COUNT), [])
    const overNodeLimit = analyzeModel(chain(MAX_NODE_COUNT + 1), [])
    expect(
      atNodeLimit.warnings.some(
        (warning) => warning.code === 'HIGH_NODE_COUNT',
      ),
    ).toBe(false)
    expect(overNodeLimit.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'HIGH_NODE_COUNT' }),
      ]),
    )

    const atTriangleLimit = new THREE.Mesh(
      nonIndexedGeometry(MAX_TRIANGLE_COUNT),
      new THREE.MeshBasicMaterial(),
    )
    const overTriangleLimit = new THREE.Mesh(
      nonIndexedGeometry(MAX_TRIANGLE_COUNT + 1),
      new THREE.MeshBasicMaterial(),
    )
    expect(
      analyzeModel(atTriangleLimit, []).warnings.some(
        (warning) => warning.code === 'HIGH_TRIANGLE_COUNT',
      ),
    ).toBe(false)
    expect(analyzeModel(overTriangleLimit, []).warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'HIGH_TRIANGLE_COUNT' }),
      ]),
    )
  })

  it('warns for oversized textures, ShaderMaterial, and unknown material types without rejecting them', () => {
    const atLimit = new THREE.Texture()
    atLimit.image = {
      width: MAX_TEXTURE_DIMENSION,
      height: MAX_TEXTURE_DIMENSION,
    }
    const oversized = new THREE.Texture()
    oversized.image = {
      width: MAX_TEXTURE_DIMENSION + 1,
      height: 1,
    }
    const shaderMaterial = new THREE.ShaderMaterial({
      uniforms: {
        atLimit: { value: atLimit },
        oversized: { value: oversized },
      },
    })
    const unknownMaterial = new THREE.MeshBasicMaterial()
    unknownMaterial.type = 'RepositoryCustomMaterial'
    const root = new THREE.Group()
    root.add(
      new THREE.Mesh(nonIndexedGeometry(1), shaderMaterial),
      new THREE.Mesh(nonIndexedGeometry(1), unknownMaterial),
    )

    const analysis = analyzeModel(root, [])

    expect(analysis.resources.textures).toEqual(
      new Set([atLimit, oversized]),
    )
    expect(
      analysis.warnings.filter(
        (warning) => warning.code === 'LARGE_TEXTURE_DIMENSION',
      ),
    ).toHaveLength(1)
    expect(
      analysis.warnings.filter(
        (warning) => warning.code === 'UNSUPPORTED_MATERIAL',
      ),
    ).toEqual([
      expect.objectContaining({ resourcePath: shaderMaterial.uuid }),
      expect.objectContaining({ resourcePath: unknownMaterial.uuid }),
    ])
  })

  it('uses intrinsic texture dimensions and ignores invalid numeric candidates', () => {
    const intrinsicImage = new THREE.Texture()
    intrinsicImage.image = {
      width: 0,
      height: 0,
      naturalWidth: MAX_TEXTURE_DIMENSION + 1,
      naturalHeight: 1,
    }
    const intrinsicVideo = new THREE.Texture()
    intrinsicVideo.image = {
      width: 320,
      height: 180,
      videoWidth: MAX_TEXTURE_DIMENSION + 2,
      videoHeight: 2160,
    }
    const invalidDimensions = new THREE.Texture()
    invalidDimensions.image = {
      width: Number.NaN,
      height: -1,
      naturalWidth: Number.POSITIVE_INFINITY,
      naturalHeight: Number.NEGATIVE_INFINITY,
      videoWidth: 0,
      videoHeight: -MAX_TEXTURE_DIMENSION,
    }
    const root = new THREE.Group()
    root.add(
      new THREE.Mesh(
        nonIndexedGeometry(1),
        new THREE.MeshBasicMaterial({ map: intrinsicImage }),
      ),
      new THREE.Mesh(
        nonIndexedGeometry(1),
        new THREE.MeshBasicMaterial({ map: intrinsicVideo }),
      ),
      new THREE.Mesh(
        nonIndexedGeometry(1),
        new THREE.MeshBasicMaterial({ map: invalidDimensions }),
      ),
    )

    const warnings = analyzeModel(root, []).warnings.filter(
      (warning) => warning.code === 'LARGE_TEXTURE_DIMENSION',
    )

    expect(warnings).toEqual([
      expect.objectContaining({ resourcePath: intrinsicImage.uuid }),
      expect.objectContaining({ resourcePath: intrinsicVideo.uuid }),
    ])
  })

  it('reports imported glTF extension metadata without mutating it', () => {
    const root = new THREE.Group()
    const extensionMetadata = {
      EXT_repository_fixture: { enabled: true },
    }
    root.userData.gltfExtensions = extensionMetadata

    const analysis = analyzeModel(root, [])

    expect(analysis.warnings).toEqual([
      expect.objectContaining({
        code: 'UNSUPPORTED_GLTF_EXTENSION',
        resourcePath: root.uuid,
      }),
    ])
    expect(root.userData.gltfExtensions).toBe(extensionMetadata)
  })
})
