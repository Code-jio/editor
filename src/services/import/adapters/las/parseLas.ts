import type { JsonObject, JsonValue } from '@/types/json'
import type { LasAttribute, LasDecoder, LasPointData } from './types'

export const MAX_LAS_POINTS = 2_000_000
export const MAX_LAS_BYTES = 256 * 1024 * 1024
const RECORD_LENGTHS = [20, 28, 26, 34, 57, 63, 30, 36, 38, 59, 67]
const decoder = new TextDecoder()

interface LasHeader {
  version: string
  minor: number
  format: number
  recordLength: number
  pointCount: number
  dataOffset: number
  compressed: boolean
  scale: number[]
  offset: number[]
  metadata: JsonObject
  warnings: LasPointData['warnings']
}

function text(view: DataView, offset: number, length: number): string {
  return decoder.decode(new Uint8Array(view.buffer, view.byteOffset + offset, length)).replace(/\0.*$/su, '').trim()
}

function integer64(view: DataView, offset: number, label: string): number {
  const value = view.getBigUint64(offset, true)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError(`LAS ${label} exceeds a safe integer.`)
  return Number(value)
}

export function readLasHeader(bytes: ArrayBuffer): LasHeader {
  if (bytes.byteLength > MAX_LAS_BYTES) throw new RangeError('LAS/LAZ files are limited to 256 MiB per import.')
  if (bytes.byteLength < 227) throw new SyntaxError('LAS header is truncated.')
  const view = new DataView(bytes)
  if (text(view, 0, 4) !== 'LASF') throw new SyntaxError('The file does not have a LASF signature.')
  const minor = view.getUint8(25)
  if (view.getUint8(24) !== 1 || minor > 4) throw new SyntaxError('Only LAS versions 1.0 through 1.4 are supported.')
  const minimumHeader = minor === 4 ? 375 : minor === 3 ? 235 : 227
  const headerSize = view.getUint16(94, true)
  if (headerSize < minimumHeader || headerSize > bytes.byteLength) throw new SyntaxError('LAS header size is invalid or truncated.')
  const formatByte = view.getUint8(104)
  const format = formatByte & 0x3f
  if ((formatByte & 0x40) !== 0 || format > 10 || (minor < 4 && format > (minor === 3 ? 5 : minor === 2 ? 3 : 1))) {
    throw new SyntaxError('The LAS point record format is not supported for this file version.')
  }
  const compressed = (formatByte & 0x80) !== 0
  if (compressed && [4, 5, 9, 10].includes(format)) throw new SyntaxError('LAZ waveform point formats 4, 5, 9 and 10 are not supported by the decoder; convert to uncompressed LAS first.')
  const recordLength = view.getUint16(105, true)
  if (recordLength < RECORD_LENGTHS[format]!) throw new SyntaxError('LAS point records are shorter than their declared format.')
  const legacyCount = view.getUint32(107, true)
  const extendedCount = minor === 4 ? integer64(view, 247, 'point count') : 0
  const pointCount = extendedCount || legacyCount
  if (pointCount === 0) throw new SyntaxError('The LAS file contains no points.')
  if (pointCount > MAX_LAS_POINTS) throw new RangeError('LAS/LAZ imports are limited to 2,000,000 points; no points were sampled or discarded.')
  if (extendedCount && legacyCount && extendedCount !== legacyCount) throw new SyntaxError('LAS legacy and extended point counts disagree.')
  const dataOffset = view.getUint32(96, true)
  if (dataOffset < headerSize || dataOffset >= bytes.byteLength) throw new SyntaxError('LAS point data offset is outside the file.')
  const dataEnd = dataOffset + pointCount * recordLength
  if (!compressed && dataEnd > bytes.byteLength) throw new SyntaxError('LAS point records are truncated.')
  const scale = [131, 139, 147].map((offset) => view.getFloat64(offset, true))
  const offset = [155, 163, 171].map((offset) => view.getFloat64(offset, true))
  if (!scale.every((value) => Number.isFinite(value) && value > 0) || !offset.every(Number.isFinite)) {
    throw new SyntaxError('LAS coordinate scale and offset must be finite, with positive scale.')
  }
  const sourceBounds = {
    min: [187, 203, 219].map((offset) => view.getFloat64(offset, true)),
    max: [179, 195, 211].map((offset) => view.getFloat64(offset, true)),
  }
  if (!sourceBounds.min.every(Number.isFinite) || !sourceBounds.max.every(Number.isFinite) || sourceBounds.min.some((value, axis) => value > sourceBounds.max[axis]!)) {
    throw new SyntaxError('LAS declared bounds are invalid.')
  }
  const warnings: LasPointData['warnings'] = []
  const records: JsonValue[] = []
  const crs: JsonObject = {}
  let metadataBytes = 0
  let omittedPayload = false
  const readRecord = (recordOffset: number, extended: boolean): number => {
    const headerLength = extended ? 60 : 54
    if (recordOffset + headerLength > bytes.byteLength) throw new SyntaxError('LAS metadata record header is truncated.')
    const length = extended ? integer64(view, recordOffset + 20, 'metadata length') : view.getUint16(recordOffset + 20, true)
    const end = recordOffset + headerLength + length
    if (end > bytes.byteLength || (!extended && end > dataOffset)) throw new SyntaxError('LAS metadata payload is truncated or overlaps point data.')
    const userId = text(view, recordOffset + 2, 16)
    const recordId = view.getUint16(recordOffset + 18, true)
    const description = text(view, recordOffset + (extended ? 28 : 22), 32)
    records.push({ userId, recordId, description, byteLength: length, extended })
    if (userId === 'LASF_Projection' && [2111, 2112, 34735, 34736, 34737].includes(recordId)) {
      metadataBytes += length
      if (metadataBytes > 1024 * 1024) throw new RangeError('LAS CRS metadata is limited to 1 MiB.')
      const start = recordOffset + headerLength
      if (recordId === 2111 || recordId === 2112 || recordId === 34737) crs[String(recordId)] = text(view, start, length)
      else if (recordId === 34735) {
        if (length % 2 !== 0) throw new SyntaxError('LAS GeoTIFF key metadata has an invalid length.')
        crs[String(recordId)] = Array.from({ length: length / 2 }, (_, index) => view.getUint16(start + index * 2, true))
      } else {
        if (length % 8 !== 0) throw new SyntaxError('LAS GeoTIFF double metadata has an invalid length.')
        const values = Array.from({ length: length / 8 }, (_, index) => view.getFloat64(start + index * 8, true))
        if (!values.every(Number.isFinite)) throw new SyntaxError('LAS CRS metadata contains non-finite values.')
        crs[String(recordId)] = values
      }
    } else if (userId !== 'laszip encoded') omittedPayload ||= length > 0
    return end
  }
  const recordCount = view.getUint32(100, true)
  const extendedRecordCount = minor === 4 ? view.getUint32(243, true) : 0
  if (recordCount + extendedRecordCount > 4096) throw new RangeError('LAS metadata is limited to 4,096 records.')
  let cursor = headerSize
  for (let index = 0; index < recordCount; index += 1) cursor = readRecord(cursor, false)
  if (extendedRecordCount > 0) {
    cursor = integer64(view, 235, 'extended metadata offset')
    if (cursor < (compressed ? dataOffset : dataEnd)) throw new SyntaxError('LAS extended metadata overlaps point data.')
    for (let index = 0; index < extendedRecordCount; index += 1) cursor = readRecord(cursor, true)
  }
  if (recordLength > RECORD_LENGTHS[format]!) warnings.push({ code: 'LAS_EXTRA_BYTES_NOT_IMPORTED', message: 'LAS Extra Bytes fields are not imported; their bytes remain only in the source file.' })
  if ([4, 5, 9, 10].includes(format)) warnings.push({ code: 'LAS_WAVEFORM_NOT_IMPORTED', message: 'LAS waveform packet descriptors and samples are not imported; point positions and supported attributes remain available.' })
  if (omittedPayload) warnings.push({ code: 'LAS_METADATA_PAYLOAD_NOT_IMPORTED', message: 'LAS custom metadata payloads are not imported. Record descriptions and supported CRS records are available in userData.pointCloud.' })
  return {
    version: `1.${minor}`, minor, format, recordLength, pointCount, dataOffset, compressed, scale, offset, warnings,
    metadata: {
      sourceFormat: compressed ? 'laz' : 'las', lasVersion: `1.${minor}`, recordFormat: format, pointCount,
      fileSourceId: view.getUint16(4, true), globalEncoding: view.getUint16(6, true),
      systemIdentifier: text(view, 26, 32), generatingSoftware: text(view, 58, 32),
      creationDay: view.getUint16(90, true), creationYear: view.getUint16(92, true),
      sourceBounds, scale, offset, crs, records,
      coordinatePolicy: 'Local float32 positions plus object translation equal source XYZ. Axes and units are unchanged; CRS is retained without reprojection.',
      perPointUserDataAttribute: '_user_data',
    },
  }
}

/** Decodes records identically for uncompressed LAS and the real LAZ WASM reader. */
export function parseLasRecords(bytes: ArrayBuffer, laz?: LasDecoder, progress?: (value: number) => void): LasPointData {
  const header = readLasHeader(bytes)
  const { pointCount, format, recordLength } = header
  if (header.compressed && laz === undefined) throw new Error('LAZ decompression requires the local laz-perf decoder.')
  const modern = format >= 6
  const colorOffset = format === 2 ? 20 : [3, 5].includes(format) ? 28 : [7, 8, 10].includes(format) ? 30 : undefined
  const gpsOffset = modern ? 22 : [1, 3, 4, 5].includes(format) ? 20 : undefined
  const attributes: Record<string, LasAttribute> = {}
  const add = (name: string, array: LasAttribute['array'], itemSize = 1): LasAttribute['array'] => {
    attributes[name] = { array, itemSize }
    return array
  }
  const positions = add('position', new Float32Array(pointCount * 3), 3)
  const intensity = add('_intensity', new Uint16Array(pointCount))
  const classification = add('_classification', new Uint8Array(pointCount))
  const userData = add('_user_data', new Uint8Array(pointCount))
  const returnNumber = add('_return_number', new Uint8Array(pointCount))
  const numberOfReturns = add('_number_of_returns', new Uint8Array(pointCount))
  const sourceId = add('_point_source_id', new Uint16Array(pointCount))
  const scanAngle = add('_scan_angle', new Float32Array(pointCount))
  const flags = add('_classification_flags', new Uint8Array(pointCount))
  const scanFlags = add('_scan_flags', new Uint8Array(pointCount))
  const scannerChannel = modern ? add('_scanner_channel', new Uint8Array(pointCount)) : undefined
  const color = colorOffset === undefined ? undefined : add('color', new Float32Array(pointCount * 3), 3)
  const gps = gpsOffset === undefined ? undefined : add('_gps_time', new Uint16Array(pointCount * 4), 4)
  const nir = [8, 10].includes(format) ? add('_near_infrared', new Uint16Array(pointCount)) : undefined
  let filePointer = 0
  let pointPointer = 0
  let reader: InstanceType<LasDecoder['LASZip']> | undefined
  const sourceView = new DataView(bytes)
  const origin: [number, number, number] = [0, 0, 0]
  const firstInteger = [0, 0, 0]
  try {
    if (header.compressed && laz !== undefined) {
      filePointer = laz._malloc(bytes.byteLength)
      pointPointer = laz._malloc(recordLength)
      if (!filePointer || !pointPointer) throw new Error('Unable to allocate LAZ decoder memory.')
      laz.HEAPU8.set(new Uint8Array(bytes), filePointer)
      reader = new laz.LASZip()
      reader.open(filePointer, bytes.byteLength)
      if (reader.getCount() !== pointCount || reader.getPointLength() !== recordLength || reader.getPointFormat() !== format) throw new SyntaxError('LAZ decoder output disagrees with the file header.')
    }
    for (let index = 0; index < pointCount; index += 1) {
      reader?.getPoint(pointPointer)
      // Emscripten can grow its memory during decode; use the current view each time.
      const view = reader && laz ? new DataView(laz.HEAPU8.buffer, pointPointer, recordLength) : sourceView
      const start = reader ? 0 : header.dataOffset + index * recordLength
      for (let axis = 0; axis < 3; axis += 1) {
        const raw = view.getInt32(start + axis * 4, true)
        if (index === 0) {
          firstInteger[axis] = raw
          origin[axis] = raw * header.scale[axis]! + header.offset[axis]!
          if (!Number.isFinite(origin[axis])) throw new SyntaxError('LAS source coordinates overflow.')
        }
        const local = Math.fround((raw - firstInteger[axis]!) * header.scale[axis]!)
        if (!Number.isFinite(local)) throw new SyntaxError('LAS coordinates exceed the supported float32 range.')
        positions[index * 3 + axis] = local
      }
      intensity[index] = view.getUint16(start + 12, true)
      const returnBits = view.getUint8(start + 14)
      returnNumber[index] = returnBits & (modern ? 15 : 7)
      numberOfReturns[index] = (returnBits >> (modern ? 4 : 3)) & (modern ? 15 : 7)
      const flagBits = view.getUint8(start + 15)
      classification[index] = modern ? view.getUint8(start + 16) : flagBits & 31
      flags[index] = modern ? flagBits & 15 : flagBits >> 5
      scanFlags[index] = (modern ? flagBits : returnBits) >> 6
      if (scannerChannel) scannerChannel[index] = (flagBits >> 4) & 3
      userData[index] = view.getUint8(start + 17)
      sourceId[index] = view.getUint16(start + (modern ? 20 : 18), true)
      scanAngle[index] = modern ? view.getInt16(start + 18, true) * 0.006 : view.getInt8(start + 16)
      if (gps && gpsOffset !== undefined) {
        if (!Number.isFinite(view.getFloat64(start + gpsOffset, true))) throw new SyntaxError('LAS GPS time is non-finite.')
        for (let word = 0; word < 4; word += 1) gps[index * 4 + word] = view.getUint16(start + gpsOffset + word * 2, true)
      }
      if (color && colorOffset !== undefined) {
        for (let component = 0; component < 3; component += 1) color[index * 3 + component] = view.getUint16(start + colorOffset + component * 2, true) / 65535
      }
      if (nir) nir[index] = view.getUint16(start + 36, true)
      if (index % 16384 === 0) progress?.(0.1 + 0.85 * index / pointCount)
    }
  } finally {
    try { reader?.delete() } finally {
      if (laz && pointPointer) laz._free(pointPointer)
      if (laz && filePointer) laz._free(filePointer)
    }
  }
  if (gps) header.metadata.gpsTimeEncoding = { attribute: '_gps_time', encoding: 'Four little-endian uint16 words of the original IEEE754 float64 value, in low-to-high order.' }
  header.metadata.origin = origin
  header.metadata.attributes = Object.keys(attributes)
  header.metadata.attributeMeanings = {
    _user_data: 'Original LAS per-point unsigned byte. Separate from editable object userData.',
    _classification_flags: 'Bits 0–3: synthetic, key-point, withheld, overlap (overlap only for formats 6–10).',
    _scan_flags: 'Bit 0: scan direction. Bit 1: edge of flight line.',
    _scan_angle: 'Degrees (float32); legacy angle is integral, modern angle is raw signed short × 0.006.',
    _gps_time: 'Original IEEE754 float64 represented by four uint16 words; interpret time using globalEncoding bit 0.',
    color: 'LAS unsigned 16-bit RGB normalized by 65535 to float32.',
  }
  header.metadata.coordinatePrecision = 'Local XYZ uses float32; original integer coordinate bytes are not retained.'
  return { attributes, origin, userData: { pointCloud: header.metadata }, warnings: header.warnings }
}
