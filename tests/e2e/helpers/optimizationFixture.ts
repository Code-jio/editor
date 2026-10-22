import { deflateSync } from 'node:zlib'

export type OptimizationBrowserFile = { name: string; mimeType: string; buffer: Buffer }

export interface OptimizationFixtureJson {
  asset: { version: string; generator: string }
  scene: number
  scenes: { name: string; nodes: number[]; extras: Record<string, unknown> }[]
  nodes: { name: string; mesh: number; extras: Record<string, unknown> }[]
  meshes: { primitives: { attributes: Record<string, number>; indices?: number; material: number; mode: number }[] }[]
  buffers: { byteLength: number; uri?: string }[]
  bufferViews: { buffer: number; byteOffset: number; byteLength: number }[]
  accessors: { bufferView: number; componentType: number; count: number; type: string; min?: number[]; max?: number[] }[]
  materials: { name: string; doubleSided: boolean; pbrMetallicRoughness: { baseColorTexture?: { index: number }; baseColorFactor?: number[]; metallicFactor: number; roughnessFactor: number }; extras: Record<string, unknown> }[]
  images: { uri?: string; bufferView?: number; mimeType: string }[]
  textures: { source: number }[]
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, bytes: Buffer): Buffer {
  const chunk = Buffer.alloc(bytes.length + 12)
  chunk.writeUInt32BE(bytes.length, 0)
  chunk.write(type, 4)
  bytes.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + bytes.length)), 8 + bytes.length)
  return chunk
}

function checkerPng(): Buffer {
  const width = 256
  const height = 128
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  const scanlines = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = y * (width * 4 + 1) + 1 + x * 4
    const alternate = (Math.floor(x / 16) + Math.floor(y / 16)) % 2 === 0
    scanlines.set(alternate ? [184, 100, 56, 255] : [62, 101, 96, 255], offset)
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(scanlines)), pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function binaryGlb(json: OptimizationFixtureJson, binary: Buffer): Buffer {
  const raw = Buffer.from(JSON.stringify(json))
  const text = Buffer.alloc(Math.ceil(raw.length / 4) * 4, 0x20)
  raw.copy(text)
  const payload = Buffer.alloc(Math.ceil(binary.length / 4) * 4)
  binary.copy(payload)
  const header = Buffer.alloc(20)
  header.writeUInt32LE(0x46546c67, 0)
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(28 + text.length + payload.length, 8)
  header.writeUInt32LE(text.length, 12)
  header.writeUInt32LE(0x4e4f534a, 16)
  const binHeader = Buffer.alloc(8)
  binHeader.writeUInt32LE(payload.length, 0)
  binHeader.writeUInt32LE(0x004e4942, 4)
  return Buffer.concat([header, text, binHeader, payload])
}

/** Owned 800-triangle sloped grid, plus point/line primitives and a 256x128 texture. */
export function optimizationFixture(format: 'glb' | 'gltf'): OptimizationBrowserFile[] {
  const segments = 20
  const positions: number[] = []
  const normals: number[] = []
  const texcoords: number[] = []
  const indices: number[] = []
  const normalLength = Math.hypot(-0.125, -0.25, 1)
  for (let y = 0; y <= segments; y++) for (let x = 0; x <= segments; x++) {
    positions.push(2 * x / segments, y / segments, 0.25 * (x + y) / segments)
    normals.push(-0.125 / normalLength, -0.25 / normalLength, 1 / normalLength)
    texcoords.push(x / segments, y / segments)
    if (x < segments && y < segments) {
      const index = y * (segments + 1) + x
      indices.push(index, index + 1, index + segments + 1, index + 1, index + segments + 2, index + segments + 1)
    }
  }
  const chunks: Buffer[] = []
  const bufferViews: OptimizationFixtureJson['bufferViews'] = []
  let byteOffset = 0
  function addChunk(bytes: Buffer): number {
    const index = bufferViews.length
    bufferViews.push({ buffer: 0, byteOffset, byteLength: bytes.length })
    const padded = Buffer.alloc(Math.ceil(bytes.length / 4) * 4)
    bytes.copy(padded)
    chunks.push(padded)
    byteOffset += padded.length
    return index
  }
  function floatChunk(values: number[]): number {
    const bytes = Buffer.alloc(values.length * 4)
    values.forEach((value, index) => bytes.writeFloatLE(value, index * 4))
    return addChunk(bytes)
  }
  const positionView = floatChunk(positions)
  const normalView = floatChunk(normals)
  const texcoordView = floatChunk(texcoords)
  const indexBytes = Buffer.alloc(indices.length * 2)
  indices.forEach((value, index) => indexBytes.writeUInt16LE(value, index * 2))
  const indexView = addChunk(indexBytes)
  const pointsView = floatChunk([0, 0, 0, 1, 0.5, 0.25, 2, 1, 0.5])
  const lineView = floatChunk([0, 0, 0, 2, 1, 0.5])
  const png = checkerPng()
  const image = format === 'glb'
    ? { bufferView: addChunk(png), mimeType: 'image/png' }
    : { uri: 'optimization-checker.png', mimeType: 'image/png' }
  const json: OptimizationFixtureJson = {
    asset: { version: '2.0', generator: 'Owned optimization browser regression fixture' }, scene: 0,
    scenes: [{ name: 'OptimizationAssembly', nodes: [0, 1, 2], extras: { assemblyId: 'assembly-42', units: 'business-units' } }],
    nodes: [
      { name: 'OptimizationGrid', mesh: 0, extras: { assetId: 'part-42', units: 'business-unit', details: { revision: 1, tags: ['owned', 'fixture'] } } },
      { name: 'SurveyPoints', mesh: 1, extras: { pointGroupId: 'scan-42' } },
      { name: 'ReferenceLine', mesh: 2, extras: { lineGroupId: 'line-42' } },
    ],
    meshes: [
      { primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0, mode: 4 }] },
      { primitives: [{ attributes: { POSITION: 4 }, material: 1, mode: 0 }] },
      { primitives: [{ attributes: { POSITION: 5 }, material: 1, mode: 1 }] },
    ],
    buffers: [{ byteLength: byteOffset, ...(format === 'gltf' ? { uri: 'optimization-grid.bin' } : {}) }],
    bufferViews,
    accessors: [
      { bufferView: positionView, componentType: 5126, count: positions.length / 3, type: 'VEC3', min: [0, 0, 0], max: [2, 1, 0.5] },
      { bufferView: normalView, componentType: 5126, count: normals.length / 3, type: 'VEC3' },
      { bufferView: texcoordView, componentType: 5126, count: texcoords.length / 2, type: 'VEC2' },
      { bufferView: indexView, componentType: 5123, count: indices.length, type: 'SCALAR' },
      { bufferView: pointsView, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [2, 1, 0.5] },
      { bufferView: lineView, componentType: 5126, count: 2, type: 'VEC3', min: [0, 0, 0], max: [2, 1, 0.5] },
    ],
    materials: [
      { name: 'GridFinish', doubleSided: true, pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.7 }, extras: { materialId: 'finish-42' } },
      { name: 'Reference', doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.1, 0.8, 0.7, 1], metallicFactor: 0, roughnessFactor: 1 }, extras: { materialId: 'reference-42' } },
    ],
    images: [image], textures: [{ source: 0 }],
  }
  const binary = Buffer.concat(chunks)
  if (format === 'glb') return [{ name: 'optimization-grid.glb', mimeType: 'model/gltf-binary', buffer: binaryGlb(json, binary) }]
  return [
    { name: 'optimization-grid.gltf', mimeType: 'model/gltf+json', buffer: Buffer.from(JSON.stringify(json)) },
    { name: 'optimization-grid.bin', mimeType: 'application/octet-stream', buffer: binary },
    { name: 'optimization-checker.png', mimeType: 'image/png', buffer: png },
  ]
}

export function readGlbJson(bytes: Buffer): {
  nodes: { name?: string; extras?: Record<string, unknown> }[]
  images?: { mimeType?: string }[]
  extensionsRequired?: string[]
} {
  if (bytes.readUInt32LE(0) !== 0x46546c67) throw new Error('Expected GLB artifact')
  return JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString())
}
