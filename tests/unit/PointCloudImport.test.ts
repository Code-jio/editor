import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { PointCloudImportAdapter } from '@/services/import/adapters/PointCloudImportAdapter'
import type { AdapterInput } from '@/services/import/adapters/ModelImportAdapter'
import { parsePointCloud, type TextPointCloudFormat } from '@/services/import/adapters/pointCloudParsing'
import { createPointCloudFixtures } from '../fixtures/point-cloud-fixtures.mjs'

const fixtures = createPointCloudFixtures()
const buffer = (data: Uint8Array | string): ArrayBuffer => typeof data === 'string' ? new TextEncoder().encode(data).buffer : new Uint8Array(data).buffer
const ascii = fixtures.get('generated/point-cloud/colored-ascii.pcd')!.toString()
const parse = (data: Uint8Array | string, format: TextPointCloudFormat = 'pcd', signal?: AbortSignal) => parsePointCloud(buffer(data), format, signal)

function input(data: Uint8Array | string, format: TextPointCloudFormat): AdapterInput {
  return {
    item: { format, mainFile: { displayName: `cloud.${format}`, byteLength: buffer(data).byteLength } },
    attempt: { readMainAsArrayBuffer: async () => buffer(data) },
    manager: new THREE.LoadingManager(),
  } as AdapterInput
}

describe('point cloud import', () => {
  it.each(['ascii', 'binary', 'compressed'])('preserves PCD %s geometry and field values', async (encoding) => {
    const result = await parse(fixtures.get(`generated/point-cloud/colored-${encoding}.pcd`)!)
    try {
      const geometry = result.geometry
      expect(Array.from(geometry.getAttribute('position').array)).toEqual([0, 0, 0, 2, 0, 0, 2, 1, 0])
      expect(Array.from(geometry.getAttribute('color').array)).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1])
      expect(Array.from(geometry.getAttribute('normal').array)).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 1])
      expect(Array.from(geometry.getAttribute('_intensity').array)).toEqual([12.5, -2.25, 100])
      const label = geometry.getAttribute('_label_low').getX(0) + geometry.getAttribute('_label_high').getX(0) * 65536
      expect(label).toBe(4_000_000_001)
      expect(geometry.getAttribute('_label_low').array).toBeInstanceOf(Uint16Array)
      expect(Array.from(geometry.getAttribute('_pcd_temperature_0').array)).toEqual([20, 22, 24])
      expect(Array.from(geometry.getAttribute('_pcd_temperature_1').array)).toEqual([21, 23, 25])
      expect(result.metadata).toMatchObject({ format: 'pcd', pointCount: 3, width: 3, height: 1, viewpoint: [10, 20, 30, 1, 0, 0, 0] })
      expect(result.metadata.fields).toContainEqual(expect.objectContaining({ name: 'label', encoding: 'unsigned-int32-low16-high16' }))
      expect(JSON.parse(JSON.stringify(result.metadata))).toEqual(result.metadata)
    } finally { result.geometry.dispose() }
  })

  it.each(['colored.xyz', 'plain.xyz', 'scan.pts'])('imports %s with editable object userData and pixel-sized points', async (name) => {
    const result = await new PointCloudImportAdapter().parse(input(fixtures.get(`generated/point-cloud/${name}`)!, name.endsWith('pts') ? 'pts' : 'xyz'))
    const root = result.root as THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>
    try {
      expect(root.type).toBe('Points')
      expect(root.name).toBe('cloud')
      expect(root.geometry.getAttribute('position').count).toBe(3)
      expect(root.material.size).toBe(3)
      expect(root.material.sizeAttenuation).toBe(false)
      expect(root.material.vertexColors).toBe(name !== 'plain.xyz')
      expect(root.userData.pointCloud.pointCount).toBe(3)
      if (name === 'scan.pts') expect(root.geometry.getAttribute('_intensity').getX(1)).toBe(-2.25)
    } finally { root.geometry.dispose(); root.material.dispose() }
  })

  it('rebases large coordinates without changing world placement or losing small separations', async () => {
    const result = await new PointCloudImportAdapter().parse(input(fixtures.get('generated/point-cloud/georeferenced.xyz')!, 'xyz'))
    const root = result.root as THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>
    try {
      expect(root.position.toArray()).toEqual([6000000, 4000000, 50])
      expect(Array.from(root.geometry.getAttribute('position').array)).toEqual([0, 0, 0, 0.125, 0.25, 0.5])
      expect(root.userData.pointCloud.origin).toEqual([6000000, 4000000, 50])
      expect(new THREE.Box3().setFromObject(root).max.toArray()).toEqual([6000000.125, 4000000.25, 50.5])
    } finally { root.geometry.dispose(); root.material.dispose() }
  })

  it.each([3, 4, 6, 7])('supports counted PTS with %i columns', async (columns) => {
    const points: Record<number, string> = { 3: '1 2 3', 4: '1 2 3 -4', 6: '1 2 3 4 5 6', 7: '1 2 3 -4 5 6 7' }
    const result = await parse(`1\n${points[columns]}\n`, 'pts')
    expect(result.geometry.getAttribute('position').count).toBe(1)
    expect(result.origin).toEqual([1, 2, 3])
    result.geometry.dispose()
  })

  it('preserves signed 32-bit labels without an illegal glTF INT accessor', async () => {
    const source = ascii.replace('F F F U F F F F U F', 'F F F U F F F F I F').replace('4000000001', '-2147483648')
    const result = await parse(source)
    try {
      expect(result.geometry.getAttribute('_label_low').getX(0)).toBe(0)
      expect(result.geometry.getAttribute('_label_high').getX(0)).toBe(32768)
      expect(result.metadata.fields).toContainEqual(expect.objectContaining({ name: 'label', encoding: 'signed-int32-twos-complement-low16-high16' }))
    } finally { result.geometry.dispose() }
  })

  it('preserves unsigned and signed small integers, and raw non-unit normals', async () => {
    const result = await parse([
      'VERSION .7', 'FIELDS x y z intensity label classification signed8 signed16 normal_x normal_y normal_z',
      'SIZE 4 4 4 4 2 1 1 2 4 4 4', 'TYPE F F F F U U I I F F F',
      'WIDTH 2', 'HEIGHT 1', 'POINTS 2', 'DATA ascii',
      '0 0 0 10 65535 255 -128 -32768 0 0 2',
      '1 0 0 20 1 7 127 32767 0 0 0', '',
    ].join('\n'))
    try {
      expect(result.geometry.getAttribute('_label').array).toBeInstanceOf(Uint16Array)
      expect(result.geometry.getAttribute('_pcd_classification').array).toBeInstanceOf(Uint8Array)
      expect(result.geometry.getAttribute('_pcd_signed8').getX(0)).toBe(-128)
      expect(result.geometry.getAttribute('_pcd_signed16').getX(1)).toBe(32767)
      expect(result.geometry.getAttribute('_pcd_normal_z').getX(0)).toBe(2)
      expect(result.geometry.getAttribute('_pcd_normal_z').getX(1)).toBe(0)
      expect(Array.from(result.geometry.getAttribute('normal').array)).toEqual([0, 0, 1, 1, 0, 0])
    } finally { result.geometry.dispose() }
  })

  it('preserves Float64 PCD coordinate differences before conversion to Float32', async () => {
    const header = new TextEncoder().encode('VERSION .7\nFIELDS x y z\nSIZE 8 8 8\nTYPE F F F\nWIDTH 2\nHEIGHT 1\nDATA binary\n')
    const bytes = new Uint8Array(header.length + 48)
    bytes.set(header)
    const values = [6000000, 4000000, 50, 6000000.125, 4000000.25, 50.5]
    const view = new DataView(bytes.buffer, header.length)
    values.forEach((value, index) => view.setFloat64(index * 8, value, true))
    const result = await parse(bytes)
    expect(result.origin).toEqual([6000000, 4000000, 50])
    expect(Array.from(result.geometry.getAttribute('position').array)).toEqual([0, 0, 0, 0.125, 0.25, 0.5])
    result.geometry.dispose()
  })

  it('decodes float-packed RGB and unsigned packed RGBA including alpha', async () => {
    const packed = new DataView(new ArrayBuffer(4))
    packed.setUint32(0, 0x00ff0000, true)
    const rgb = await parse(`VERSION .7\nFIELDS x y z rgb\nSIZE 4 4 4 4\nTYPE F F F F\nWIDTH 1\nHEIGHT 1\nDATA ascii\n0 0 0 ${packed.getFloat32(0, true)}\n`)
    expect(Array.from(rgb.geometry.getAttribute('color').array)).toEqual([1, 0, 0])
    rgb.geometry.dispose()
    const source = `VERSION .7\nFIELDS x y z rgba\nSIZE 4 4 4 4\nTYPE F F F U\nWIDTH 1\nHEIGHT 1\nDATA ascii\n0 0 0 ${0x80ff0000}\n`
    const result = await new PointCloudImportAdapter().parse(input(source, 'pcd'))
    const root = result.root as THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>
    try {
      expect(root.geometry.getAttribute('color').itemSize).toBe(4)
      expect(root.geometry.getAttribute('color').getW(0)).toBeCloseTo(128 / 255)
      expect(root.material.transparent).toBe(true)
    } finally { root.geometry.dispose(); root.material.dispose() }
  })

  it('supports separate RGB fields and keeps additional fields beside packed RGB', async () => {
    const result = await parse('VERSION .7\nFIELDS x y z r g b\nSIZE 4 4 4 1 1 1\nTYPE F F F U U U\nWIDTH 1\nHEIGHT 1\nDATA ascii\n0 0 0 255 0 0\n')
    expect(Array.from(result.geometry.getAttribute('color').array)).toEqual([1, 0, 0])
    result.geometry.dispose()
    const additional = await parse('VERSION .7\nFIELDS x y z rgb r\nSIZE 4 4 4 4 2\nTYPE F F F U U\nWIDTH 1\nHEIGHT 1\nDATA ascii\n0 0 0 255 123\n')
    expect(additional.geometry.getAttribute('_pcd_r').getX(0)).toBe(123)
    additional.geometry.dispose()
  })

  it('accepts CRLF, tabs and omitted COUNT/POINTS with a complete PCD header', async () => {
    const source = ascii.replace('temperature', 'temperature_a temperature_b').replace('SIZE 4 4 4 4 4 4 4 4 4 4', 'SIZE 4 4 4 4 4 4 4 4 4 4 4')
      .replace('TYPE F F F U F F F F U F', 'TYPE F F F U F F F F U F F').replace(/COUNT[^\n]+\n/u, '').replace('POINTS 3\n', '').replaceAll(' ', '\t').replaceAll('\n', '\r\n')
    const result = await parse(source)
    expect(result.metadata.pointCount).toBe(3)
    result.geometry.dispose()
  })

  it('decodes valid LZF backreferences as well as literal runs', async () => {
    const header = 'VERSION .7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nWIDTH 1\nHEIGHT 1\nPOINTS 1\nDATA binary_compressed\n'
    // One literal zero followed by an 11-byte overlapping backreference.
    const sizes = new Uint8Array(8)
    new DataView(sizes.buffer).setUint32(0, 5, true)
    new DataView(sizes.buffer).setUint32(4, 12, true)
    const result = await parse(new Uint8Array([...new TextEncoder().encode(header), ...sizes, 0, 0, 224, 2, 0]))
    expect(Array.from(result.geometry.getAttribute('position').array)).toEqual([0, 0, 0])
    result.geometry.dispose()
  })

  it.each([
    ['empty', '', 'xyz'],
    ['mixed XYZ layouts', '0 0 0\n1 1 1 255 0 0', 'xyz'],
    ['extra XYZ columns', '0 0 0 1', 'xyz'],
    ['fractional RGB', '0 0 0 255.5 0 0', 'xyz'],
    ['negative RGB', '0 0 0 -1 0 0', 'xyz'],
    ['oversized RGB', '0 0 0 256 0 0', 'xyz'],
    ['NaN', 'NaN 0 0', 'xyz'],
    ['infinity', '0 0 Infinity', 'xyz'],
    ['hexadecimal', '0x20 0 0', 'xyz'],
    ['Float32 overflow', '0 0 0\n1e39 0 0', 'xyz'],
    ['wrong PTS count', '2\n0 0 0', 'pts'],
    ['missing PTS count', '0 0 0', 'pts'],
    ['negative PTS count', '-1\n0 0 0', 'pts'],
    ['too many PTS points', '2000001\n0 0 0', 'pts'],
  ])('rejects %s without silently dropping point data', async (_label, source, format) => {
    await expect(parse(source, format as TextPointCloudFormat)).rejects.toThrow()
  })

  it.each([
    ['invalid dimensions', ascii.replace('WIDTH 3', 'WIDTH 4')],
    ['duplicate fields', ascii.replace('FIELDS x y z', 'FIELDS x x z')],
    ['unknown type', ascii.replace('TYPE F F F', 'TYPE X F F')],
    ['fractional count', ascii.replace('COUNT 1 1 1', 'COUNT 1.5 1 1')],
    ['unsupported double attribute', ascii.replace('SIZE 4 4 4 4 4 4 4 4', 'SIZE 4 4 4 4 4 4 4 8')],
    ['truncated body', ascii.slice(0, ascii.lastIndexOf('\n', ascii.length - 2))],
    ['surplus points', `${ascii}0 0 0 0 0 0 1 0 0 0 0\n`],
    ['surplus columns', ascii.replace('20 21\n', '20 21 22\n')],
    ['integer range', ascii.replace('4000000001', '4294967296')],
    ['fractional integer', ascii.replace('4000000001', '1.5')],
    ['non-finite coordinate', ascii.replace('0 0 0 16711680', 'NaN 0 0 16711680')],
    ['oversized header', 'PCD'],
    ['non-ASCII header', ascii.replace('# Owned editor fixture', '# 点云')],
    ['duplicate header field', ascii.replace('VERSION .7', 'VERSION .7\nVERSION .7')],
    ['unknown header field', ascii.replace('VERSION .7', 'UNKNOWN .7')],
    ['multiple width values', ascii.replace('WIDTH 3', 'WIDTH 3 4')],
    ['unsupported version', ascii.replace('VERSION .7', 'VERSION .6')],
    ['invalid field size', ascii.replace('SIZE 4 4 4', 'SIZE 3 4 4')],
    ['incomplete normal', ascii.replace('normal_z', 'curvature')],
    ['missing coordinate', ascii.replace('FIELDS x y z', 'FIELDS x y a')],
    ['incorrect packed color size', ascii.replace('SIZE 4 4 4 4', 'SIZE 4 4 4 2')],
    ['invalid viewpoint', ascii.replace('VIEWPOINT 10 20 30 1 0 0 0', 'VIEWPOINT 10 20 30')],
    ['huge decompressed allocation', ascii.replaceAll('WIDTH 3', 'WIDTH 2000000').replaceAll('POINTS 3', 'POINTS 2000000').replace('COUNT 1 1 1 1 1 1 1 1 1 2', 'COUNT 1 1 1 1 1 1 1 1 1 55')],
  ])('rejects PCD %s', async (_label, source) => {
    await expect(parse(source)).rejects.toThrow()
  })

  it('rejects binary truncation and invalid compressed size or references', async () => {
    const binary = fixtures.get('generated/point-cloud/colored-binary.pcd')!
    await expect(parse(binary.subarray(0, -1))).rejects.toThrow('二进制长度')
    const compressed = new Uint8Array(fixtures.get('generated/point-cloud/colored-compressed.pcd')!)
    const bodyOffset = new TextDecoder().decode(compressed).indexOf('DATA binary_compressed\n') + 'DATA binary_compressed\n'.length
    const invalidLength = new Uint8Array(compressed)
    new DataView(invalidLength.buffer).setUint32(bodyOffset + 4, 1234, true)
    await expect(parse(invalidLength)).rejects.toThrow('压缩长度')
    compressed[bodyOffset + 8] = 32
    await expect(parse(compressed)).rejects.toThrow('回溯引用')
  })

  it('supports cancellation after parsing has started and disposes allocated geometry', async () => {
    const controller = new AbortController()
    const dispose = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose')
    const pending = parse(ascii, 'pcd', controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(dispose).toHaveBeenCalledOnce()
    dispose.mockRestore()
    await expect(parse(ascii, 'pcd', controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('yields while counting large text files so cancellation can happen before allocation', async () => {
    const controller = new AbortController()
    const dispose = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose')
    const pending = parse('0 0 0\n'.repeat(20_000), 'xyz', controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(dispose).not.toHaveBeenCalled()
    dispose.mockRestore()
  })

  it('wraps main file read failure and rejects oversized sources before reading', async () => {
    const source = input('0 0 0', 'xyz')
    source.attempt.readMainAsArrayBuffer = vi.fn().mockRejectedValue(new Error('unreadable'))
    await expect(new PointCloudImportAdapter().parse(source)).rejects.toMatchObject({ name: 'MainFileReadError' })
    source.item.mainFile.byteLength = 256 * 1024 * 1024 + 1
    vi.mocked(source.attempt.readMainAsArrayBuffer).mockClear()
    await expect(new PointCloudImportAdapter().parse(source)).rejects.toThrow('256 MiB')
    expect(source.attempt.readMainAsArrayBuffer).not.toHaveBeenCalled()
  })
})
