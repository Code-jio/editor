import { Buffer } from 'node:buffer'

export const pointCloudFixtureDefinitions = [
  { path: 'generated/point-cloud/colored-ascii.pcd', semantic: 'Owned ASCII PCD with color, normals, intensity, unsigned label, and custom two-component temperature.' },
  { path: 'generated/point-cloud/colored-binary.pcd', semantic: 'Owned little-endian binary PCD with the same semantic fields as ASCII.' },
  { path: 'generated/point-cloud/colored-compressed.pcd', semantic: 'Owned LZF compressed, field-major PCD with the same semantic fields as ASCII.' },
  { path: 'generated/point-cloud/colored.xyz', semantic: 'Owned XYZRGB point cloud with three colored points.' },
  { path: 'generated/point-cloud/plain.xyz', semantic: 'Owned XYZ cloud without color.' },
  { path: 'generated/point-cloud/scan.pts', semantic: 'Owned counted XYZ intensity RGB PTS cloud.' },
  { path: 'generated/point-cloud/georeferenced.xyz', semantic: 'Owned large world-coordinate XYZ cloud preserving sub-unit point distances through a local origin.' },
]

const points = [
  [0, 0, 0, 0xff0000, 0, 0, 1, 12.5, 4_000_000_001, 20, 21],
  [2, 0, 0, 0x00ff00, 0, 0, 1, -2.25, 7, 22, 23],
  [2, 1, 0, 0x0000ff, 0, 0, 1, 100, 42, 24, 25],
]

const fields = [
  { type: 'F', count: 1 }, { type: 'F', count: 1 }, { type: 'F', count: 1 },
  { type: 'U', count: 1 }, { type: 'F', count: 1 }, { type: 'F', count: 1 },
  { type: 'F', count: 1 }, { type: 'F', count: 1 }, { type: 'U', count: 1 },
  { type: 'F', count: 2 },
]

/** Literal LZF runs are deterministic valid compressed data; independent of a compressor dependency. */
function literalLzf(bytes) {
  const chunks = []
  for (let offset = 0; offset < bytes.length; offset += 32) {
    const chunk = bytes.subarray(offset, offset + 32)
    chunks.push(Buffer.from([chunk.length - 1]), chunk)
  }
  return Buffer.concat(chunks)
}

function pcd(encoding) {
  const header = Buffer.from([
    '# Owned editor fixture', 'VERSION .7',
    'FIELDS x y z rgb normal_x normal_y normal_z intensity label temperature',
    'SIZE 4 4 4 4 4 4 4 4 4 4', 'TYPE F F F U F F F F U F',
    'COUNT 1 1 1 1 1 1 1 1 1 2', 'WIDTH 3', 'HEIGHT 1',
    'VIEWPOINT 10 20 30 1 0 0 0', 'POINTS 3', `DATA ${encoding}`, '',
  ].join('\n'))
  if (encoding === 'ascii') return Buffer.concat([header, Buffer.from(`${points.map((point) => point.join(' ')).join('\n')}\n`)])
  const body = Buffer.alloc(points.length * 44)
  let offset = 0
  let column = 0
  for (const field of fields) {
    for (let row = 0; row < points.length; row += 1) {
      for (let component = 0; component < field.count; component += 1) {
        const target = encoding === 'binary_compressed' ? offset : row * 44 + (column + component) * 4
        const value = points[row][column + component]
        if (field.type === 'U') body.writeUInt32LE(value, target)
        else body.writeFloatLE(value, target)
        offset += 4
      }
    }
    column += field.count
  }
  if (encoding === 'binary') return Buffer.concat([header, body])
  const compressed = literalLzf(body)
  const sizes = Buffer.alloc(8)
  sizes.writeUInt32LE(compressed.length, 0)
  sizes.writeUInt32LE(body.length, 4)
  return Buffer.concat([header, sizes, compressed])
}

export function createPointCloudFixtures() {
  return new Map([
    ['generated/point-cloud/colored-ascii.pcd', pcd('ascii')],
    ['generated/point-cloud/colored-binary.pcd', pcd('binary')],
    ['generated/point-cloud/colored-compressed.pcd', pcd('binary_compressed')],
    ['generated/point-cloud/colored.xyz', Buffer.from('# Owned colored XYZ\n0 0 0 255 0 0\n2 0 0 0 255 0\n2 1 0 0 0 255\n')],
    ['generated/point-cloud/plain.xyz', Buffer.from('0 0 0\n2 0 0\n2 1 0\n')],
    ['generated/point-cloud/scan.pts', Buffer.from('3\n0 0 0 12.5 255 0 0\n2 0 0 -2.25 0 255 0\n2 1 0 100 0 0 255\n')],
    ['generated/point-cloud/georeferenced.xyz', Buffer.from('6000000 4000000 50\n6000000.125 4000000.25 50.5\n')],
  ])
}
