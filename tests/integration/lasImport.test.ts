import * as THREE from 'three'
import { afterEach, describe, expect, it } from 'vitest'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

import lasUrl from '../fixtures/generated/pointcloud/georeferenced.las?url'
import lazUrl from '../fixtures/generated/pointcloud/georeferenced.laz?url'
import legacyUrl from '../fixtures/generated/pointcloud/legacy.laz?url'
import { LasImportAdapter } from '@/services/import/adapters/LasImportAdapter'
import { decodeLas } from '@/services/import/adapters/las/LasWorkerClient'
import type { AdapterInput } from '@/services/import/adapters/ModelImportAdapter'
import type { LoadQueueItem } from '@/types/editor'

const roots: THREE.Object3D[] = []
afterEach(() => {
  for (const root of roots.splice(0)) root.traverse((object) => {
    if (object instanceof THREE.Points) {
      object.geometry.dispose()
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) material.dispose()
    }
  })
})

async function input(url: string, format: 'las' | 'laz'): Promise<AdapterInput> {
  const bytes = await (await fetch(url)).arrayBuffer()
  return {
    item: { format, mainFile: { displayName: `survey.${format}` } } as LoadQueueItem,
    manager: new THREE.LoadingManager(),
    attempt: {
      readMainAsArrayBuffer: async () => bytes,
      readMainAsText: async () => { throw new Error('LAS is binary') },
      resolve: () => { throw new Error('Decoder assets must not be resolved through user model paths') },
      listResolutionWarnings: () => [], dispose: () => {},
    },
  }
}

describe('real LAS/LAZ worker imports', () => {
  it.each([
    ['LAS 1.4', lasUrl, 'las', 7],
    ['LAZ 1.4 layered', lazUrl, 'laz', 7],
    ['LAZ 1.2 legacy', legacyUrl, 'laz', 3],
  ] as const)('imports %s with source placement and native userdata bytes', async (_, url, format, recordFormat) => {
    const result = await new LasImportAdapter().parse(await input(url, format))
    roots.push(result.root)
    const root = result.root as THREE.Points
    expect(root.isPoints).toBe(true)
    expect(root.geometry.getAttribute('position').count).toBe(4)
    expect(root.position.toArray()).toEqual([600000, 5000000, 100])
    expect(root.geometry.getAttribute('position').getX(3)).toBeCloseTo(0.001, 8)
    expect(Array.from(root.geometry.getAttribute('_user_data').array)).toEqual([200, 201, 202, 203])
    expect(Array.from(root.geometry.getAttribute('_intensity').array)).toEqual([2000, 2001, 2002, 2003])
    expect(root.userData.pointCloud).toMatchObject({ pointCount: 4, recordFormat, perPointUserDataAttribute: '_user_data' })
    expect(result.warnings).toEqual([])
  }, 30_000)

  it('exports editable business userdata, exact GPS words and attributes through POINTS GLB', async () => {
    const { root } = await new LasImportAdapter().parse(await input(lazUrl, 'laz'))
    roots.push(root)
    root.userData.asset = { id: 'survey-42', inspection: { approved: true }, label: '点云扫描' }
    const source = root as THREE.Points
    const bytes = await new GLTFExporter().parseAsync(root, { binary: true }) as ArrayBuffer
    const document = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, new DataView(bytes).getUint32(12, true))))
    expect(document.meshes[0].primitives[0].mode).toBe(0)
    const gpsAccessor = document.accessors[document.meshes[0].primitives[0].attributes._GPS_TIME]
    expect(gpsAccessor).toMatchObject({ componentType: 5123, type: 'VEC4', count: 4 })
    const restored = await new GLTFLoader().parseAsync(bytes, '')
    roots.push(restored.scene)
    const cloud = restored.scene.getObjectByName('survey') as THREE.Points
    expect(cloud.isPoints).toBe(true)
    expect(cloud.userData.asset).toEqual(root.userData.asset)
    expect(cloud.userData.pointCloud).toEqual(root.userData.pointCloud)
    expect(cloud.position.toArray()).toEqual(root.position.toArray())
    for (const name of Object.keys(source.geometry.attributes)) {
      const before = source.geometry.getAttribute(name)
      const after = cloud.geometry.getAttribute(name)
      expect(after.count).toBe(before.count)
      expect(after.itemSize).toBe(before.itemSize)
      for (let index = 0; index < before.count; index += 1) {
        for (let component = 0; component < before.itemSize; component += 1) expect(after.getComponent(index, component)).toBe(before.getComponent(index, component))
      }
    }
  }, 30_000)

  it('fails a truncated compressed source without hanging or leaving an active decoder', async () => {
    const bytes = await (await fetch(lazUrl)).arrayBuffer()
    await expect(decodeLas(bytes.slice(0, 480), { timeoutMs: 5000 })).rejects.toThrow()
  }, 10_000)
})
