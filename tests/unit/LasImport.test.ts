import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createLasFixture } from '../fixtures/las-fixtures.mjs'
import { parseLasRecords, readLasHeader } from '@/services/import/adapters/las/parseLas'
import { decodeLas } from '@/services/import/adapters/las/LasWorkerClient'
import { buildLasPoints } from '@/services/import/adapters/LasImportAdapter'
import type { LasDecoder, LasPointData, LasWorkerMessage } from '@/services/import/adapters/las/types'

const fixture = (format = 7, minor = 4): ArrayBuffer => Uint8Array.from(createLasFixture(format, minor)).buffer

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('LAS point and metadata preservation', () => {
  it.each(Array.from({ length: 11 }, (_, index) => index))('parses record format %i with LAS user-data bytes', (format) => {
    const parsed = parseLasRecords(fixture(format))
    expect(Array.from(parsed.attributes._user_data!.array)).toEqual([200, 201, 202, 203])
    expect(Array.from(parsed.attributes._intensity!.array)).toEqual([2000, 2001, 2002, 2003])
    expect(Array.from(parsed.attributes._point_source_id!.array)).toEqual([512, 513, 514, 515])
    expect(Array.from(parsed.attributes._return_number!.array)).toEqual([1, 1, 1, 1])
    expect(Array.from(parsed.attributes._number_of_returns!.array)).toEqual([2, 2, 2, 2])
    expect(parsed.origin).toEqual([600000, 5000000, 100])
    expect(parsed.attributes.position!.array[9]).toBeCloseTo(0.001, 8)
    expect(parsed.userData.pointCloud).toMatchObject({ lasVersion: '1.4', recordFormat: format, perPointUserDataAttribute: '_user_data' })
    if ([4, 5, 9, 10].includes(format)) expect(parsed.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'LAS_WAVEFORM_NOT_IMPORTED' })]))
    else expect(parsed.warnings).toEqual([])
  })

  it.each([0, 1, 2, 3])('accepts legacy LAS 1.%i headers', (minor) => {
    expect(readLasHeader(fixture(0, minor)).version).toBe(`1.${minor}`)
  })

  it('preserves GPS time bit-for-bit as unsigned short VEC4 for glTF', () => {
    const data = parseLasRecords(fixture())
    const attribute = data.attributes._gps_time!
    expect(attribute.itemSize).toBe(4)
    expect(attribute.array).toBeInstanceOf(Uint16Array)
    const restored = new DataView(new ArrayBuffer(8))
    for (let word = 0; word < 4; word += 1) restored.setUint16(word * 2, attribute.array[word]!, true)
    expect(restored.getFloat64(0, true)).toBe(123456789.123456)
    expect(data.userData.pointCloud).toHaveProperty('gpsTimeEncoding.attribute', '_gps_time')
  })

  it('retains world placement and local millimetre precision with editable JSON metadata', () => {
    const root = buildLasPoints(parseLasRecords(fixture()), 'survey.las')
    expect(root).toBeInstanceOf(THREE.Points)
    expect(root.position.toArray()).toEqual([600000, 5000000, 100])
    expect(root.geometry.getAttribute('position').getX(3)).toBeCloseTo(0.001, 8)
    expect(root.material).toMatchObject({ size: 3, sizeAttenuation: false })
    root.userData.business = { id: 'asset-42' }
    expect(JSON.parse(JSON.stringify(root.userData)).business.id).toBe('asset-42')
    expect(new THREE.Box3().setFromObject(root).min.toArray()).toEqual([600000, 5000000, 100])
    root.geometry.dispose()
    ;(root.material as THREE.Material).dispose()
  })

  it('keeps 16-bit RGB, modern classes, flags, scan channels, and NIR', () => {
    const data = parseLasRecords(fixture(8))
    expect(data.attributes.color!.array[0]).toBe(1)
    expect(data.attributes.color!.array[2]).toBeCloseTo(32768 / 65535, 7)
    expect(data.attributes._classification!.array[0]).toBe(42)
    expect(data.attributes._classification_flags!.array[0]).toBe(5)
    expect(data.attributes._scanner_channel!.array[0]).toBe(2)
    expect(data.attributes._scan_flags!.array[0]).toBe(1)
    expect(data.attributes._scan_angle!.array[0]).toBe(-12)
    expect(data.attributes._near_infrared!.array[0]).toBe(1234)
  })

  it('separates legacy classification from its packed flags', () => {
    const data = parseLasRecords(fixture(0, 2))
    expect(data.attributes._classification!.array[0]).toBe(2)
    expect(data.attributes._classification_flags!.array[0]).toBe(5)
    expect(data.attributes._scan_angle!.array[0]).toBe(-20)
  })
})

describe('LAS validation', () => {
  it.each([
    ['signature', (view: DataView) => view.setUint8(0, 0), /signature/],
    ['unsupported version', (view: DataView) => view.setUint8(25, 5), /versions/],
    ['header size', (view: DataView) => view.setUint16(94, 200, true), /header size/],
    ['format', (view: DataView) => view.setUint8(104, 20), /record format/],
    ['old compressor flag', (view: DataView) => view.setUint8(104, 71), /record format/],
    ['record length', (view: DataView) => view.setUint16(105, 1, true), /shorter/],
    ['empty', (view: DataView) => view.setBigUint64(247, 0n, true), /no points/],
    ['point limit', (view: DataView) => view.setBigUint64(247, 2_000_001n, true), /2,000,000/],
    ['unsafe count', (view: DataView) => view.setBigUint64(247, 2n ** 60n, true), /safe integer/],
    ['count mismatch', (view: DataView) => view.setUint32(107, 5, true), /disagree/],
    ['data offset', (view: DataView) => view.setUint32(96, 9000, true), /offset/],
    ['zero scale', (view: DataView) => view.setFloat64(131, 0, true), /scale/],
    ['offset infinity', (view: DataView) => view.setFloat64(155, Infinity, true), /offset/],
    ['reversed bounds', (view: DataView) => view.setFloat64(179, 0, true), /bounds/],
    ['metadata limit', (view: DataView) => view.setUint32(100, 4097, true), /4,096/],
    ['metadata overlap', (view: DataView) => view.setUint32(100, 1, true), /metadata/],
    ['NaN GPS', (view: DataView) => view.setFloat64(375 + 22, NaN, true), /GPS time/],
  ] as const)('rejects %s', (_, mutate, message) => {
    const bytes = fixture()
    mutate(new DataView(bytes))
    expect(() => parseLasRecords(bytes)).toThrow(message)
  })

  it('rejects header and record truncation before reading any points', () => {
    expect(() => parseLasRecords(fixture().slice(0, 100))).toThrow('header is truncated')
    expect(() => parseLasRecords(fixture().slice(0, -1))).toThrow('records are truncated')
  })

  it('requires the real decoder for a compressed stream', () => {
    const bytes = fixture()
    new DataView(bytes).setUint8(104, 135)
    expect(() => parseLasRecords(bytes)).toThrow('local laz-perf decoder')
  })

  it('frees WASM allocations when a decoder fails', () => {
    const bytes = fixture()
    new DataView(bytes).setUint8(104, 135)
    const remove = vi.fn()
    const free = vi.fn()
    const malloc = vi.fn().mockReturnValueOnce(8).mockReturnValueOnce(1024)
    const decoder: LasDecoder = {
      HEAPU8: new Uint8Array(4096), _malloc: malloc, _free: free,
      LASZip: class {
        open() { throw new Error('bad compressed stream') }
        getPoint() {}
        getCount() { return 4 }
        getPointLength() { return 36 }
        getPointFormat() { return 7 }
        delete() { remove() }
      },
    }
    expect(() => parseLasRecords(bytes, decoder)).toThrow('bad compressed stream')
    expect(remove).toHaveBeenCalledOnce()
    expect(free.mock.calls).toEqual([[1024], [8]])
  })

  it('rejects compressed waveform formats before entering unsupported WASM code', () => {
    for (const format of [4, 5, 9, 10]) {
      const bytes = fixture(format)
      new DataView(bytes).setUint8(104, format | 0x80)
      expect(() => parseLasRecords(bytes)).toThrow('waveform point formats')
    }
  })

  it('keeps CRS WKT and record summaries; warns when custom payloads are not retained', () => {
    const original = fixture()
    const wkt = new TextEncoder().encode('LOCAL_CS["Synthetic fixture"]\0')
    const shift = 54 + wkt.length + 55
    const bytes = new Uint8Array(original.byteLength + shift)
    bytes.set(new Uint8Array(original, 0, 375))
    bytes.set(new Uint8Array(original, 375), 375 + shift)
    const view = new DataView(bytes.buffer)
    view.setUint32(96, 375 + shift, true)
    view.setUint32(100, 2, true)
    bytes.set(new TextEncoder().encode('LASF_Projection'), 377)
    view.setUint16(393, 2112, true)
    view.setUint16(395, wkt.length, true)
    bytes.set(wkt, 429)
    const custom = 429 + wkt.length
    bytes.set(new TextEncoder().encode('owned_fixture'), custom + 2)
    view.setUint16(custom + 18, 42, true)
    view.setUint16(custom + 20, 1, true)
    bytes[custom + 54] = 123
    const data = parseLasRecords(bytes.buffer)
    expect(data.userData.pointCloud).toHaveProperty('crs.2112', 'LOCAL_CS["Synthetic fixture"]')
    expect(data.userData.pointCloud).toHaveProperty('records', expect.arrayContaining([expect.objectContaining({ userId: 'owned_fixture', recordId: 42, byteLength: 1 })]))
    expect(data.warnings).toEqual([expect.objectContaining({ code: 'LAS_METADATA_PAYLOAD_NOT_IMPORTED' })])
  })

  it('validates extended metadata ranges and preserves supported EVLR text', () => {
    const original = fixture()
    const wkt = new TextEncoder().encode('LOCAL_CS["EVLR"]\0')
    const bytes = new Uint8Array(original.byteLength + 60 + wkt.length)
    bytes.set(new Uint8Array(original))
    const view = new DataView(bytes.buffer)
    view.setBigUint64(235, BigInt(original.byteLength), true)
    view.setUint32(243, 1, true)
    bytes.set(new TextEncoder().encode('LASF_Projection'), original.byteLength + 2)
    view.setUint16(original.byteLength + 18, 2112, true)
    view.setBigUint64(original.byteLength + 20, BigInt(wkt.length), true)
    bytes.set(wkt, original.byteLength + 60)
    expect(parseLasRecords(bytes.buffer).userData.pointCloud).toHaveProperty('crs.2112', 'LOCAL_CS["EVLR"]')
    view.setBigUint64(235, 400n, true)
    expect(() => parseLasRecords(bytes.buffer)).toThrow('overlaps')
  })

  it('reports unhandled extra bytes without pretending they survived import', () => {
    const original = fixture()
    const bytes = new Uint8Array(original.byteLength + 4)
    bytes.set(new Uint8Array(original, 0, 375))
    for (let index = 0; index < 4; index += 1) bytes.set(new Uint8Array(original, 375 + index * 36, 36), 375 + index * 37)
    new DataView(bytes.buffer).setUint16(105, 37, true)
    const parsed = parseLasRecords(bytes.buffer)
    expect(parsed.attributes._user_data!.array[3]).toBe(203)
    expect(parsed.warnings).toEqual([expect.objectContaining({ code: 'LAS_EXTRA_BYTES_NOT_IMPORTED' })])
  })
})

class FakeWorker {
  onmessage: Worker['onmessage'] = null
  onerror: Worker['onerror'] = null
  onmessageerror: Worker['onmessageerror'] = null
  postMessage = vi.fn()
  terminate = vi.fn()
  message(data: LasWorkerMessage) { this.onmessage?.call(this as unknown as Worker, new MessageEvent('message', { data })) }
}
function harness() {
  const worker = new FakeWorker()
  const factory = vi.fn(() => worker as unknown as Worker)
  return { worker, factory }
}

describe('LAS worker cleanup', () => {
  it('transfers input and terminates once on success, including later cleanup', async () => {
    const { worker, factory } = harness()
    const cleanups: (() => void)[] = []
    const bytes = fixture()
    const progress = vi.fn()
    const promise = decodeLas(bytes, { workerFactory: factory, registerCleanup: (cleanup) => cleanups.push(cleanup), reportProgress: progress })
    expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith(bytes, [bytes])
    worker.message({ type: 'progress', value: 0.5 })
    const result = parseLasRecords(fixture())
    worker.message({ type: 'result', result })
    await expect(promise).resolves.toBe(result)
    cleanups[0]!()
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(worker.onmessage).toBeNull()
    expect(progress).toHaveBeenCalledWith(0.5)
  })

  it('cancels active decoding and ignores late replies', async () => {
    const { worker, factory } = harness()
    const controller = new AbortController()
    const promise = decodeLas(fixture(), { workerFactory: factory, signal: controller.signal })
    controller.abort()
    worker.message({ type: 'result', result: {} as LasPointData })
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' })
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('does not start an already cancelled import', async () => {
    const { factory } = harness()
    await expect(decodeLas(fixture(), { workerFactory: factory, signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' })
    expect(factory).not.toHaveBeenCalled()
  })

  it.each(['error', 'messageerror', 'parser', 'unexpected'] as const)('terminates on %s failures', async (kind) => {
    const { worker, factory } = harness()
    const promise = decodeLas(fixture(), { workerFactory: factory })
    if (kind === 'error') worker.onerror?.call(worker as unknown as Worker, { message: 'worker crashed', preventDefault: vi.fn() } as unknown as ErrorEvent)
    else if (kind === 'messageerror') worker.onmessageerror?.call(worker as unknown as Worker, new MessageEvent('messageerror'))
    else if (kind === 'parser') worker.message({ type: 'error', message: 'invalid points' })
    else worker.message({ type: 'unknown' } as unknown as LasWorkerMessage)
    await expect(promise).rejects.toThrow()
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('terminates a decoder that times out', async () => {
    vi.useFakeTimers()
    const { worker, factory } = harness()
    const promise = decodeLas(fixture(), { workerFactory: factory, timeoutMs: 10 })
    const check = expect(promise).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(11)
    await check
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('fails cleanly when worker construction is blocked', async () => {
    await expect(decodeLas(fixture(), { workerFactory: () => { throw new Error('blocked') } })).rejects.toThrow('blocked')
  })
})
