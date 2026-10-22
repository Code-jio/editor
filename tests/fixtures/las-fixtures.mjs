import { Buffer } from 'node:buffer'

const lengths = [20, 28, 26, 34, 57, 63, 30, 36, 38, 59, 67]

/** Original deterministic georeferenced points, including actual LAS user-data bytes. */
export function createLasFixture(format = 7, minor = 4) {
  const headerSize = minor === 4 ? 375 : minor === 3 ? 235 : 227
  const count = 4
  const recordLength = lengths[format]
  const bytes = Buffer.alloc(headerSize + count * recordLength)
  bytes.write('LASF')
  bytes[24] = 1
  bytes[25] = minor
  bytes.write('Editor owned synthetic fixture', 26)
  bytes.write('Editor LAS fixture v1', 58)
  bytes.writeUInt16LE(1, 90)
  bytes.writeUInt16LE(2026, 92)
  bytes.writeUInt16LE(headerSize, 94)
  bytes.writeUInt32LE(headerSize, 96)
  bytes[104] = format
  bytes.writeUInt16LE(recordLength, 105)
  if (format < 6) {
    bytes.writeUInt32LE(count, 107)
    bytes.writeUInt32LE(count, 111)
  }
  if (minor === 4) {
    bytes.writeBigUInt64LE(BigInt(count), 247)
    bytes.writeBigUInt64LE(BigInt(count), 255)
  }
  for (let axis = 0; axis < 3; axis += 1) {
    bytes.writeDoubleLE(0.001, 131 + axis * 8)
    bytes.writeDoubleLE([600000, 5000000, 100][axis], 155 + axis * 8)
    bytes.writeDoubleLE([600001, 5000001, 101][axis], 179 + axis * 16)
    bytes.writeDoubleLE([600000, 5000000, 100][axis], 187 + axis * 16)
  }
  const raw = [[0, 0, 0], [1000, 0, 0], [0, 1000, 0], [1, 1, 1000]]
  const modern = format >= 6
  const colorOffset = format === 2 ? 20 : [3, 5].includes(format) ? 28 : [7, 8, 10].includes(format) ? 30 : undefined
  const gpsOffset = modern ? 22 : [1, 3, 4, 5].includes(format) ? 20 : undefined
  for (let index = 0; index < count; index += 1) {
    const start = headerSize + index * recordLength
    raw[index].forEach((value, axis) => bytes.writeInt32LE(value, start + axis * 4))
    bytes.writeUInt16LE(2000 + index, start + 12)
    bytes[start + 14] = modern ? 0x21 : 0x11
    bytes[start + 15] = modern ? 0x65 : 0xa2
    if (modern) bytes[start + 16] = 42 + index
    else bytes.writeInt8(-20, start + 16)
    bytes[start + 17] = 200 + index
    if (modern) bytes.writeInt16LE(-2000, start + 18)
    bytes.writeUInt16LE(512 + index, start + (modern ? 20 : 18))
    if (gpsOffset !== undefined) bytes.writeDoubleLE(123456789.123456 + index, start + gpsOffset)
    if (colorOffset !== undefined) [65535, index * 1000, 32768].forEach((value, component) => bytes.writeUInt16LE(value, start + colorOffset + component * 2))
    if ([8, 10].includes(format)) bytes.writeUInt16LE(1234, start + 36)
  }
  return bytes
}

export const lasFixtureDefinitions = [
  { path: 'generated/pointcloud/georeferenced.las', semantic: 'Original LAS 1.4 format 7: four georeferenced colored points with classification, intensity, exact GPS times and LAS user-data bytes.' },
  { path: 'generated/pointcloud/georeferenced.laz', semantic: 'The owned LAS 1.4 format 7 fixture compressed with laspy 2.6.1 and lazrs 0.8.0; real layered LAZ decoding.' },
  { path: 'generated/pointcloud/legacy.laz', semantic: 'Original LAS 1.2 format 3 fixture compressed with laspy 2.6.1 and lazrs 0.8.0; real legacy LAZ decoding.' },
]

// Frozen owned encodings. Regeneration and SHA-256 checksums: las-fixtures.md.
const modernLaz = "TEFTRgAAAAAAAAAAAAAAAAAAAAAAAAAAAQRFZGl0b3Igb3duZWQgc3ludGhldGljIGZpeHR1cmUAAEVkaXRvciBMQVMgZml4dHVyZSB2MQAAAAAAAAAAAAAAAQDqB3cB2wEAAAEAAACHJAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD8qfHSTWJQP/yp8dJNYlA//Knx0k1iUD8AAAAAgE8iQQAAAADQElNBAAAAAAAAWUAAAAAAgk8iQQAAAACATyJBAAAAQNASU0EAAAAA0BJTQQAAAAAAQFlAAAAAAAAAWUAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABsYXN6aXAgZW5jb2RlZAAAvFYuAGh0dHA6Ly9sYXN6aXAub3JnAAAAAAAAAAAAAAAAAAAAAwAAAAICAAAAAAAAUMMAAP////////////////////8CAAoAHgADAAsABgADAHgCAAAAAAAAAAAAAAAAAAAAAAAA0AchZSrIMPgAAkBrflQ0b51B//8AAACABAAAAA8AAAAHAAAABwAAAAAAAAAFAAAAAAAAAAcAAAAFAAAACwAAAAwAAABgqexcqp7XjCiddFsAAAAABP2/AAAAKywXagAAAAfBwwAAycpmGwAAAAfBwwAAKeKY6pQ1KGd9AACZz0cx0ypiplAAAAAAAAAAAQAAAEKKAAAA"
const legacyLaz = 'TEFTRgAAAAAAAAAAAAAAAAAAAAAAAAAAAQJFZGl0b3Igb3duZWQgc3ludGhldGljIGZpeHR1cmUAAEVkaXRvciBMQVMgZml4dHVyZSB2MQAAAAAAAAAAAAAAAQDqB+MATQEAAAEAAACDIgAEAAAABAAAAAAAAAAAAAAAAAAAAAAAAAD8qfHSTWJQP/yp8dJNYlA//Knx0k1iUD8AAAAAgE8iQQAAAADQElNBAAAAAAAAWUAAAAAAgk8iQQAAAACATyJBAAAAQNASU0EAAAAA0BJTQQAAAAAAQFlAAAAAAAAAWUAAAGxhc3ppcCBlbmNvZGVkAAC8VjQAaHR0cDovL2xhc3ppcC5vcmcAAAAAAAAAAAAAAAAAAAACAAAAAgIAAAAAAABQwwAA/////////////////////wMABgAUAAIABwAIAAIACAAGAAIAogEAAAAAAAAAAAAAAAAAAAAAAADQBxGi7MgAAkBrflQ0b51B//8AAACATtDrx0qBGoPzUpR/Kz4du1hTg0pbsOP6rVsGJldJc0JF8R0GFL0eAwAAAAAAAAABAAAAOucAAAA='

export function createLasFixtures() {
  return new Map([
    ['generated/pointcloud/georeferenced.las', createLasFixture()],
    ['generated/pointcloud/georeferenced.laz', Buffer.from(modernLaz, 'base64')],
    ['generated/pointcloud/legacy.laz', Buffer.from(legacyLaz, 'base64')],
  ])
}
