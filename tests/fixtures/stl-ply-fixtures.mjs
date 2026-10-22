import { Buffer } from 'node:buffer'

export const geometryFixtureDefinitions = [
  { path: 'generated/geometry/triangle-ascii.stl', semantic: 'Owned ASCII STL triangle with bounds (0,0,0) to (2,1,0).' },
  { path: 'generated/geometry/triangle-binary.stl', semantic: 'Owned binary STL triangle with Magics RGBA color (255,0,0,128).' },
  { path: 'generated/geometry/quad-ascii.ply', semantic: 'Owned ASCII PLY quad with RGB vertex colors.' },
  { path: 'generated/geometry/quad-binary.ply', semantic: 'Owned little-endian binary PLY quad with RGB vertex colors.' },
  { path: 'generated/geometry/points-ascii.ply', semantic: 'Owned three-point ASCII PLY with RGB colors and no faces.' },
  { path: 'generated/geometry/points-binary.ply', semantic: 'Owned big-endian binary PLY with RGB colors and no faces.' },
]

const vertices = [[0, 0, 0, 255, 0, 0], [2, 0, 0, 0, 255, 0], [2, 1, 0, 0, 0, 255], [0, 1, 0, 255, 255, 255]]

function ply(format, faces) {
  const points = faces ? vertices : vertices.slice(0, 3)
  const header = Buffer.from([
    'ply', `format ${format} 1.0`, 'comment Original deterministic editor fixture',
    `element vertex ${points.length}`, 'property float x', 'property float y', 'property float z',
    'property uchar red', 'property uchar green', 'property uchar blue',
    ...(faces ? ['element face 1', 'property list uchar int vertex_indices'] : []),
    'end_header', '',
  ].join('\n'))
  if (format === 'ascii') {
    return Buffer.concat([header, Buffer.from([...points.map((point) => point.join(' ')), ...(faces ? ['4 0 1 2 3'] : []), ''].join('\n'))])
  }
  const body = Buffer.alloc(points.length * 15 + (faces ? 17 : 0))
  const little = format === 'binary_little_endian'
  let offset = 0
  for (const point of points) {
    for (const value of point.slice(0, 3)) {
      if (little) body.writeFloatLE(value, offset)
      else body.writeFloatBE(value, offset)
      offset += 4
    }
    for (const value of point.slice(3)) body[offset++] = value
  }
  if (faces) {
    body[offset++] = 4
    for (let index = 0; index < 4; index += 1) {
      if (little) body.writeInt32LE(index, offset)
      else body.writeInt32BE(index, offset)
      offset += 4
    }
  }
  return Buffer.concat([header, body])
}

export function createGeometryFixtures() {
  const binaryStl = Buffer.alloc(134)
  binaryStl.write('COLOR=')
  binaryStl.set([255, 0, 0, 128], 6)
  binaryStl.writeUInt32LE(1, 80)
  ;[0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 1, 0].forEach((value, index) => binaryStl.writeFloatLE(value, 84 + index * 4))
  binaryStl.writeUInt16LE(0x8000, 132)
  return new Map([
    ['generated/geometry/triangle-ascii.stl', Buffer.from('solid owned\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 2 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid owned\n')],
    ['generated/geometry/triangle-binary.stl', binaryStl],
    ['generated/geometry/quad-ascii.ply', ply('ascii', true)],
    ['generated/geometry/quad-binary.ply', ply('binary_little_endian', true)],
    ['generated/geometry/points-ascii.ply', ply('ascii', false)],
    ['generated/geometry/points-binary.ply', ply('binary_big_endian', false)],
  ])
}
