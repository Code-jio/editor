import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createGeometryFixtures } from '../fixtures/stl-ply-fixtures.mjs'
import { GeometryImportAdapter } from '@/services/import/adapters/GeometryImportAdapter'
import type { AdapterInput } from '@/services/import/adapters/ModelImportAdapter'
import { validatePly } from '@/services/import/adapters/plyValidation'
import { collectModelResources } from '@/utils/modelStatistics'
import { disposeCollectedModelResources } from '@/editor/ResourceRegistry'

function buffer(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer
}

function input(data: ArrayBuffer, format: 'stl' | 'ply'): AdapterInput {
  return {
    item: { format, mainFile: { displayName: `owned.${format}` } },
    attempt: { readMainAsArrayBuffer: async () => data },
    manager: new THREE.LoadingManager(),
  } as AdapterInput
}

describe('GeometryImportAdapter', () => {
  for (const [path, bytes] of createGeometryFixtures()) {
    it(`loads owned ${path} with bounds, topology and color`, async () => {
      const result = await new GeometryImportAdapter().parse(input(buffer(bytes), path.endsWith('.stl') ? 'stl' : 'ply'))
      try {
        const object = result.root as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
        expect(object.name).toBe('owned')
        const bounds = new THREE.Box3().setFromObject(object)
        expect(bounds.min.toArray()).toEqual([0, 0, 0])
        expect(bounds.max.toArray()).toEqual([2, 1, 0])
        expect(object.type).toBe(path.includes('points') ? 'Points' : 'Mesh')
        if (result.root instanceof THREE.Points) {
          expect(result.root.material.size).toBe(3)
          expect(result.root.material.sizeAttenuation).toBe(false)
          expect(result.root.userData).toEqual({})
        }
        if (path.includes('quad')) expect(object.geometry.index?.count).toBe(6)
        if (!path.includes('triangle-ascii')) {
          expect(object.material.vertexColors).toBe(true)
          expect(object.geometry.getAttribute('color').getX(0)).toBe(1)
          expect(object.geometry.getAttribute('color').getY(0)).toBe(0)
        }
        if (path.endsWith('binary.stl')) {
          expect(object.material.opacity).toBeCloseTo(128 / 255)
          expect(object.material.transparent).toBe(true)
        }
      } finally {
        disposeCollectedModelResources(collectModelResources(result.root))
      }
    })
  }

  it('wraps read failures and observes an already-cancelled attempt', async () => {
    const source = input(new ArrayBuffer(0), 'stl')
    source.attempt.readMainAsArrayBuffer = vi.fn().mockRejectedValue(new Error('read failed'))
    await expect(new GeometryImportAdapter().parse(source)).rejects.toMatchObject({ name: 'MainFileReadError' })
    const controller = new AbortController()
    controller.abort()
    await expect(new GeometryImportAdapter().parse({ ...input(new ArrayBuffer(0), 'stl'), signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('rejects empty STL and disposes malformed non-finite geometry', async () => {
    const empty = new TextEncoder().encode('solid empty\nendsolid empty\n'.padEnd(100, ' ')).buffer
    await expect(new GeometryImportAdapter().parse(input(empty, 'stl'))).rejects.toThrow('no XYZ vertices')
    const invalid = buffer(createGeometryFixtures().get('generated/geometry/triangle-binary.stl')!)
    new DataView(invalid).setFloat32(96, Number.NaN, true)
    const dispose = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose')
    try {
      await expect(new GeometryImportAdapter().parse(input(invalid, 'stl'))).rejects.toThrow('non-finite')
      expect(dispose).toHaveBeenCalledOnce()
    } finally {
      dispose.mockRestore()
    }
  })
})

describe('PLY validation', () => {
  const valid = createGeometryFixtures().get('generated/geometry/quad-ascii.ply')!.toString()
  const check = (source: string): void => { validatePly(new TextEncoder().encode(source).buffer) }

  it.each([
    ['n-gons', valid.replace('4 0 1 2 3', '5 0 1 2 3 0')],
    ['short faces', valid.replace('4 0 1 2 3', '2 0 1')],
    ['out-of-range vertex references', valid.replace('4 0 1 2 3', '4 0 1 2 99')],
    ['negative indices', valid.replace('4 0 1 2 3', '4 0 1 2 -1')],
    ['fractional indices', valid.replace('4 0 1 2 3', '4 0 1 2 1.5')],
    ['NaN positions', valid.replace('0 0 0 255', 'NaN 0 0 255')],
    ['infinite positions', valid.replace('0 0 0 255', 'Infinity 0 0 255')],
    ['truncated body', valid.slice(0, -6)],
    ['extra body data', `${valid}42\n`],
    ['negative element count', valid.replace('element vertex 4', 'element vertex -1')],
    ['unbounded element count', valid.replace('element vertex 4', 'element vertex 999999999999')],
    ['missing vertex coordinate', valid.replace('property float z\n', '')],
    ['unrecognized face indices', valid.replace('vertex_indices', 'indices')],
    ['unsupported type', valid.replace('property float x', 'property int128 x')],
    ['unknown format', valid.replace('format ascii 1.0', 'format binary 1.0')],
    ['unknown version', valid.replace('format ascii 1.0', 'format ascii 2.0')],
    ['missing header', 'bad model'],
  ])('rejects %s instead of silently losing geometry', (_label, source) => {
    expect(() => check(source)).toThrow()
  })

  it('rejects binary truncation, surplus data and unsupported polygon counts', () => {
    const bytes = createGeometryFixtures().get('generated/geometry/quad-binary.ply')!
    expect(() => validatePly(buffer(bytes.subarray(0, -1)))).toThrow('truncated')
    expect(() => validatePly(buffer(new Uint8Array([...bytes, 0])))).toThrow('undeclared')
    const polygon = buffer(bytes)
    new Uint8Array(polygon)[polygon.byteLength - 17] = 5
    expect(() => validatePly(polygon)).toThrow('三角面和四边面')
  })
})
