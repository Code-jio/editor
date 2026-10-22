import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

import stepUrl from '../fixtures/generated/cad/assembly.step?url'
import igesUrl from '../fixtures/generated/cad/surface.iges?url'
import ifcUrl from '../fixtures/generated/cad/wall.ifc?url'
import { CadImportAdapter } from '@/services/import/adapters/CadImportAdapter'
import { IfcImportAdapter } from '@/services/import/adapters/IfcImportAdapter'
import { decodeCadModel } from '@/services/import/adapters/cad/CadWorkerClient'
import type { AdapterInput } from '@/services/import/adapters/ModelImportAdapter'
import { disposeCollectedModelResources } from '@/editor/ResourceRegistry'
import { collectModelResources, createCollectedModelResources } from '@/utils/modelStatistics'
import { userDataCodec } from '@/utils/userDataCodec'
import type { LoadQueueItem } from '@/types/editor'

const roots: THREE.Object3D[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    const resources = createCollectedModelResources()
    collectModelResources(root, resources)
    disposeCollectedModelResources(resources)
  }
  vi.restoreAllMocks()
})

async function input(url: string, format: LoadQueueItem['format']): Promise<AdapterInput> {
  const bytes = await (await fetch(url)).arrayBuffer()
  const fileName = `fixture.${format}`
  return {
    item: { format, mainFile: { displayName: fileName } } as LoadQueueItem,
    attempt: {
      readMainAsArrayBuffer: async () => bytes,
      readMainAsText: async () => new TextDecoder().decode(bytes),
      resolve: () => { throw new Error('CAD assets must not use model dependency resolution') },
      listResolutionWarnings: () => [],
      dispose: () => {},
    },
    manager: new THREE.LoadingManager(),
  }
}

function assertBounds(root: THREE.Object3D, min: number[], max: number[]) {
  const bounds = new THREE.Box3().setFromObject(root)
  bounds.min.toArray().forEach((value, index) => expect(value).toBeCloseTo(min[index]!, 6))
  bounds.max.toArray().forEach((value, index) => expect(value).toBeCloseTo(max[index]!, 6))
}

describe('real CAD and IFC browser WASM imports', () => {
  it.each(['step', 'stp'] as const)('imports %s with millimetres and a translated named assembly', async (format) => {
    const parsed = await new CadImportAdapter().parse(await input(stepUrl, format))
    roots.push(parsed.root)
    assertBounds(parsed.root, [1, 2, 3], [3, 3, 3.5])
    expect(parsed.root.getObjectByName('Fixture assembly')).toBeDefined()
    expect(parsed.root.getObjectByName('Metric block')).toBeDefined()
    expect(parsed.warnings[0]?.code).toBe('TESSELLATED_CAD_IMPORT')
    parsed.root.traverse((object) => expect(() => userDataCodec.normalize(object.userData)).not.toThrow())
  }, 30_000)

  it.each(['iges', 'igs'] as const)('imports %s with source units and surface color', async (format) => {
    const parsed = await new CadImportAdapter().parse(await input(igesUrl, format))
    roots.push(parsed.root)
    assertBounds(parsed.root, [0, 0, 0], [2, 1, 0])
    let triangles = 0
    let area = 0
    parsed.root.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        const positions = object.geometry.getAttribute('position')
        const indices = object.geometry.index
        triangles += indices.count / 3
        for (let offset = 0; offset < indices.count; offset += 3) {
          const a = new THREE.Vector3().fromBufferAttribute(positions, indices.getX(offset))
          const b = new THREE.Vector3().fromBufferAttribute(positions, indices.getX(offset + 1))
          const c = new THREE.Vector3().fromBufferAttribute(positions, indices.getX(offset + 2))
          area += b.sub(a).cross(c.sub(a)).length() / 2
        }
      }
    })
    expect(triangles).toBe(2)
    expect(area).toBeCloseTo(2, 6)
  }, 30_000)

  it('imports IFC identity, numeric getters, Chinese Psets, units and spatial hierarchy', async () => {
    const parsed = await new IfcImportAdapter().parse(await input(ifcUrl, 'ifc'))
    roots.push(parsed.root)
    assertBounds(parsed.root, [1, 3, -2.2], [3, 4, -2])
    const wall = parsed.root.getObjectByName('样本墙')!
    expect(wall).toBeDefined()
    expect(wall.parent?.name).toBe('Fixture storey')
    expect(wall.parent?.parent?.name).toBe('Fixture building')
    expect(wall.parent?.parent?.parent?.name).toBe('Fixture site')
    expect(wall.userData.ifc).toMatchObject({ expressID: 42, globalId: '0AAAAAAAAAAAAAAAAAAAA1', type: 'IfcWall' })
    const props = wall.userData.ifc.propertySets[0].HasProperties
    expect(props).toEqual(expect.arrayContaining([
      expect.objectContaining({ Name: expect.objectContaining({ value: 'Label' }), NominalValue: expect.objectContaining({ value: '样本墙属性' }) }),
      expect.objectContaining({ Name: expect.objectContaining({ value: 'Height' }), NominalValue: expect.objectContaining({ value: 1000, name: 'IFCLENGTHMEASURE' }), Unit: expect.objectContaining({ Prefix: expect.objectContaining({ value: 'MILLI' }) }) }),
      expect.objectContaining({ Name: expect.objectContaining({ value: 'LoadBearing' }), NominalValue: expect.objectContaining({ value: true }) }),
    ]))
    expect(parsed.root.userData.ifc.sourceUnits[0].Units[0].Prefix.value).toBe('MILLI')
    parsed.root.traverse((object) => expect(() => userDataCodec.normalize(object.userData)).not.toThrow())
    const binary = await new GLTFExporter().parseAsync(parsed.root, { binary: true })
    expect(binary).toBeInstanceOf(ArrayBuffer)
    const roundTrip = await new GLTFLoader().parseAsync(binary as ArrayBuffer, '')
    roots.push(roundTrip.scene)
    assertBounds(roundTrip.scene, [1, 3, -2.2], [3, 4, -2])
    expect(roundTrip.scene.getObjectByName('样本墙')?.userData.ifc.propertySets).toEqual(wall.userData.ifc.propertySets)
  }, 30_000)

  it.each([false, true])('handles IFC types with HasPropertySets present=%s', async (hasPsets) => {
    const source = await (await fetch(ifcUrl)).text()
    const added = `#55=IFCWALLTYPE('0AAAAAAAAAAAAAAAAAAAAD',#5,'Fixture wall type',$,$,${hasPsets ? '(#53)' : '$'},$,$,$,.NOTDEFINED.);\n#56=IFCRELDEFINESBYTYPE('0AAAAAAAAAAAAAAAAAAAAE',#5,$,$,(#42),#55);\n`
    const bytes = new TextEncoder().encode(source.replace('ENDSEC;\nEND-ISO-10303-21;', `${added}ENDSEC;\nEND-ISO-10303-21;`)).buffer
    const harness = await input(ifcUrl, 'ifc')
    harness.attempt.readMainAsArrayBuffer = async () => bytes
    const parsed = await new IfcImportAdapter().parse(harness)
    roots.push(parsed.root)
    const metadata = parsed.root.getObjectByName('样本墙')!.userData.ifc
    expect(metadata.typeObjects[0].Name.value).toBe('Fixture wall type')
    expect(metadata.typePropertySets).toHaveLength(hasPsets ? 1 : 0)
  }, 30_000)

  it('rejects malformed CAD through the worker and releases its Blob URL', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    await expect(decodeCadModel('step', 'broken.step', new TextEncoder().encode('not a STEP model').buffer)).rejects.toThrow('No renderable CAD surfaces')
    expect(revoke).toHaveBeenCalledOnce()
  }, 30_000)

  it('rejects a malformed IFC schema and releases its worker', async () => {
    const terminate = vi.spyOn(Worker.prototype, 'terminate')
    const bytes = new TextEncoder().encode('ISO-10303-21; HEADER; FILE_SCHEMA((\'NOT_IFC\')); ENDSEC; DATA; ENDSEC; END-ISO-10303-21;').buffer
    await expect(decodeCadModel('ifc', 'broken.ifc', bytes)).rejects.toThrow('IFC file or its schema')
    expect(terminate).toHaveBeenCalledOnce()
  }, 30_000)

  it('cancels a real worker during decoder initialization and revokes its URL', async () => {
    const controller = new AbortController()
    const terminate = vi.spyOn(Worker.prototype, 'terminate')
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    const bytes = await (await fetch(stepUrl)).arrayBuffer()
    const promise = decodeCadModel('step', 'assembly.step', bytes, { signal: controller.signal })
    controller.abort()
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' })
    expect(terminate).toHaveBeenCalledOnce()
    expect(revoke).toHaveBeenCalledOnce()
  })
})
