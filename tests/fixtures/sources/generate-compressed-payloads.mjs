// Maintainer-only regeneration. Normal fixture generation uses the frozen module.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { deflateSync } from 'node:zlib'

const args = process.argv.slice(2)
function option(name) {
  const index = args.indexOf(name)
  assert.ok(index >= 0 && args[index + 1], `Missing ${name}`)
  return path.resolve(args[index + 1])
}
const codecRoot = option('--codec-root')
const ktxDirectory = option('--ktx-dir')
const output = option('--output')
const requireCodec = createRequire(path.join(codecRoot, '__fixture_codecs__.cjs'))
const versions = {
  '@gltf-transform/core': '3.10.1',
  '@gltf-transform/extensions': '3.10.1',
  draco3dgltf: '1.5.7',
  meshoptimizer: '0.20.0',
}
for (const [name, version] of Object.entries(versions)) {
  const manifest = JSON.parse(await readFile(path.join(codecRoot, name, 'package.json'), 'utf8'))
  assert.equal(manifest.version, version, `Unexpected ${name} version`)
}
const { Document, NodeIO } = requireCodec('@gltf-transform/core')
const { KHRDracoMeshCompression, EXTMeshoptCompression, KHRTextureBasisu } = requireCodec('@gltf-transform/extensions')
const draco = requireCodec('draco3dgltf')
const { MeshoptEncoder, MeshoptDecoder } = requireCodec('meshoptimizer')
await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready])
const io = new NodeIO()
  .registerExtensions([KHRDracoMeshCompression, EXTMeshoptCompression, KHRTextureBasisu])
  .registerDependencies({
    'draco3d.encoder': await draco.createEncoderModule(),
    'draco3d.decoder': await draco.createDecoderModule(),
    'meshopt.encoder': MeshoptEncoder,
    'meshopt.decoder': MeshoptDecoder,
  })

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}
const ktxJs = await readFile(path.join(ktxDirectory, 'libktx.js'))
const ktxWasm = await readFile(path.join(ktxDirectory, 'libktx.wasm'))
assert.equal(sha256(ktxJs), '96422b4d0d0de173b9796711379b1525585aa03f8f662ad7794f2dd088da32c7')
assert.equal(sha256(ktxWasm), '839d8f70377b03e41a73f18ffc3839f87418079792cef4d82aae824a8241c7f0')
const sandbox = {
  require: createRequire(import.meta.url), process, console, Buffer, WebAssembly,
  TextDecoder, TextEncoder, setTimeout, clearTimeout, performance,
  __dirname: ktxDirectory, __filename: path.join(ktxDirectory, 'libktx.js'),
  module: { exports: {} }, exports: {},
}
vm.runInNewContext(ktxJs.toString('utf8'), sandbox)
const ktx = await sandbox.module.exports({ wasmBinary: ktxWasm })

const width = 8
const height = 8
const rgba = new Uint8Array(width * height * 4)
for (let y = 0; y < height; y += 1) {
  for (let x = 0; x < width; x += 1) {
    rgba.set((x < 4) === (y < 4) ? [255, 0, 0, 255] : [0, 255, 0, 255], (y * width + x) * 4)
  }
}

function crc32(data) {
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}
function pngChunk(type, bytes) {
  const data = Buffer.concat([Buffer.from(type), bytes])
  const result = Buffer.alloc(data.length + 8)
  result.writeUInt32BE(bytes.length)
  data.copy(result, 4)
  result.writeUInt32BE(crc32(data), result.length - 4)
  return result
}
function checkerPng() {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const scanlines = Buffer.alloc(height * (1 + width * 4))
  for (let y = 0; y < height; y += 1) scanlines.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (1 + width * 4) + 1)
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(scanlines, { level: 9 })), pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function checkerKtx2() {
  const info = new ktx.textureCreateInfo()
  Object.assign(info, {
    vkFormat: ktx.VkFormat.R8G8B8A8_SRGB,
    baseWidth: width, baseHeight: height, baseDepth: 1,
    numDimensions: 2, numLevels: 1, numLayers: 1, numFaces: 1,
    isArray: false, generateMipmaps: false,
  })
  const texture = new ktx.texture(info, ktx.TextureCreateStorageEnum.ALLOC_STORAGE)
  const options = new ktx.basisParams()
  try {
    assert.equal(texture.setImageFromMemory(0, 0, 0, rgba).value, 0)
    Object.assign(options, {
      uastc: true, noSSE: true, verbose: false, threadCount: 1,
      qualityLevel: 255, compressionLevel: ktx.ETC1S_DEFAULT_COMPRESSION_LEVEL,
    })
    assert.equal(texture.compressBasis(options).value, 0)
    assert.equal(texture.needsTranscoding, true)
    const result = Buffer.from(texture.writeToMemory())
    assert.equal(texture.transcodeBasis(ktx.transcode_fmt.RGBA32, 0).value, 0)
    assert.deepEqual(Buffer.from(texture.getImage(0, 0, 0)), Buffer.from(rgba))
    return result
  } finally {
    texture.delete()
    info.delete()
    options.delete()
  }
}

const expectedPositions = [-0.5, -0.5, 0, 0.5, -0.5, 0, 0, 0.5, 0]
function triangleDocument(kind, textureBytes, mimeType) {
  const document = new Document()
  const buffer = document.createBuffer()
  const positions = document.createAccessor().setType('VEC3').setArray(new Float32Array(expectedPositions)).setBuffer(buffer)
  const normals = document.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1])).setBuffer(buffer)
  const uvs = document.createAccessor().setType('VEC2').setArray(new Float32Array([0, 0, 1, 0, 0.5, 1])).setBuffer(buffer)
  const indices = document.createAccessor().setType('SCALAR').setArray(new Uint16Array([0, 1, 2])).setBuffer(buffer)
  const texture = document.createTexture('OwnedRedGreenChecker').setImage(textureBytes).setMimeType(mimeType)
  const material = document.createMaterial('Checker').setBaseColorTexture(texture).setMetallicFactor(0).setRoughnessFactor(1).setDoubleSided(true)
  material.getBaseColorTextureInfo().setMagFilter(9728).setMinFilter(9728).setWrapS(33071).setWrapT(33071)
  const primitive = document.createPrimitive().setAttribute('POSITION', positions).setAttribute('NORMAL', normals).setAttribute('TEXCOORD_0', uvs).setIndices(indices).setMaterial(material).setExtras({ fixtureGeometry: 'owned-triangle' })
  const mesh = document.createMesh('CompressedTriangle').addPrimitive(primitive)
  const node = document.createNode('CompressedTriangle').setMesh(mesh).setExtras({ fixture: 'owned-compressed-triangle', codec: kind, editable: true })
  const scene = document.createScene('CompressionFixture').addChild(node)
  document.getRoot().setDefaultScene(scene)
  return document
}
function encodeGlb(json, bin) {
  const jsonBytes = Buffer.from(JSON.stringify(json))
  const jsonLength = (jsonBytes.length + 3) & ~3
  const binLength = (bin.length + 3) & ~3
  const result = Buffer.alloc(12 + 8 + jsonLength + 8 + binLength)
  result.writeUInt32LE(0x46546c67)
  result.writeUInt32LE(2, 4)
  result.writeUInt32LE(result.length, 8)
  result.writeUInt32LE(jsonLength, 12)
  result.writeUInt32LE(0x4e4f534a, 16)
  result.fill(0x20, 20, 20 + jsonLength)
  jsonBytes.copy(result, 20)
  result.writeUInt32LE(binLength, 20 + jsonLength)
  result.writeUInt32LE(0x004e4942, 24 + jsonLength)
  bin.copy(result, 28 + jsonLength)
  return result
}
function glbParts(bytes) {
  const buffer = Buffer.from(bytes)
  const jsonLength = buffer.readUInt32LE(12)
  return { json: JSON.parse(buffer.toString('utf8', 20, 20 + jsonLength)), bin: buffer.subarray(28 + jsonLength) }
}

const fixtures = []
const png = checkerPng()
const compressedTexture = checkerKtx2()
for (const kind of ['draco', 'meshopt', 'ktx2']) {
  const doc = triangleDocument(kind, kind === 'ktx2' ? compressedTexture : png, kind === 'ktx2' ? 'image/ktx2' : 'image/png')
  const extension = kind === 'draco' ? KHRDracoMeshCompression : kind === 'meshopt' ? EXTMeshoptCompression : KHRTextureBasisu
  const configured = doc.createExtension(extension).setRequired(true)
  if (kind === 'draco') configured.setEncoderOptions({ method: KHRDracoMeshCompression.EncoderMethod.SEQUENTIAL, encodeSpeed: 5, decodeSpeed: 5, quantizationBits: { POSITION: 16, NORMAL: 16, TEXCOORD_0: 16 } })
  if (kind === 'meshopt') configured.setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE })
  const encoded = Buffer.from(await io.writeBinary(doc))
  const decoded = await io.readBinary(encoded)
  const primitive = decoded.getRoot().listMeshes()[0].listPrimitives()[0]
  assert.equal(primitive.getAttribute('POSITION').getCount(), 3)
  assert.equal(primitive.getIndices().getCount(), 3)
  for (const [index, value] of primitive.getAttribute('POSITION').getArray().entries()) assert.ok(Math.abs(value - expectedPositions[index]) < 0.0001)
  assert.deepEqual(decoded.getRoot().listNodes()[0].getExtras(), { fixture: 'owned-compressed-triangle', codec: kind, editable: true })
  fixtures.push({ path: `generated/compressed/${kind}.glb`, semantic: `Owned textured triangle requiring ${extension.EXTENSION_NAME}; includes editable extras.`, bytes: encoded })
  if (kind === 'meshopt') {
    const parts = glbParts(encoded)
    const json = JSON.parse(JSON.stringify(parts.json).replaceAll('EXT_meshopt_compression', 'KHR_meshopt_compression').replaceAll('"codec":"meshopt"', '"codec":"meshopt-khr"'))
    fixtures.push({ path: 'generated/compressed/meshopt-khr.glb', semantic: 'Owned textured triangle requiring KHR_meshopt_compression with a compatible Meshopt v0 stream; includes editable extras.', bytes: encodeGlb(json, parts.bin) })
  }
}
fixtures.push({ path: 'generated/compressed/checker.ktx2', semantic: 'Owned 8 by 8 red/green UASTC sRGB checker; one mip level, exact RGBA32 decode.', bytes: compressedTexture })

const data = fixtures.map(({ path: fixturePath, semantic, bytes }) => ({ path: fixturePath, semantic, byteLength: bytes.length, sha256: sha256(bytes), base64: bytes.toString('base64') }))
const moduleSource = `// Frozen owned assets; regeneration and provenance: compressed-fixtures.md.\n// This module deliberately has no encoder or sibling-repository dependency.\nimport { Buffer } from 'node:buffer'\n\nconst fixtures = ${JSON.stringify(data, null, 2)}\n\nexport const compressedFixtureDefinitions = fixtures.map(({ path, semantic }) => ({ path, semantic }))\n\nexport const compressedFixtureChecksums = fixtures.map(({ path, byteLength, sha256 }) => ({ path, byteLength, sha256 }))\n\nexport function createCompressedFixtures() {\n  return new Map(fixtures.map(({ path, base64 }) => [path, Buffer.from(base64, 'base64')]))\n}\n`
await writeFile(output, moduleSource, 'utf8')
console.log(JSON.stringify({ output, fixtures: data.map(({ path: fixturePath, byteLength, sha256: hash }) => ({ path: fixturePath, byteLength, sha256: hash })), sourceScript: fileURLToPath(import.meta.url) }, null, 2))
