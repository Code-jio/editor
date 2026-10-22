interface Property {
  name: string
  type: string
  countType?: string
}

interface Element {
  name: string
  count: number
  properties: Property[]
}

const scalarTypes: Record<string, readonly [number, keyof DataView]> = {
  char: [1, 'getInt8'], int8: [1, 'getInt8'],
  uchar: [1, 'getUint8'], uint8: [1, 'getUint8'],
  short: [2, 'getInt16'], int16: [2, 'getInt16'],
  ushort: [2, 'getUint16'], uint16: [2, 'getUint16'],
  int: [4, 'getInt32'], int32: [4, 'getInt32'],
  uint: [4, 'getUint32'], uint32: [4, 'getUint32'],
  float: [4, 'getFloat32'], float32: [4, 'getFloat32'],
  double: [8, 'getFloat64'], float64: [8, 'getFloat64'],
}

/** Validate topology before Three's PLYLoader can silently discard n-gons. */
export function validatePly(data: ArrayBuffer): { hasFaces: boolean } {
  const bytes = new Uint8Array(data)
  // Headers are ASCII, so string and byte offsets agree. Limit malformed header
  // scanning and leave the potentially large binary body undecoded.
  const prefix = new TextDecoder().decode(bytes.subarray(0, 1024 * 1024))
  const headerMatch = /^ply(?:\r\n|\r|\n)[\s\S]*?end_header(?:\r\n|\r|\n)/u.exec(prefix)
  if (headerMatch === null) throw new SyntaxError('PLY header is missing or exceeds 1 MiB.')
  const header = headerMatch[0]
  if ([...header].some((character) => character.charCodeAt(0) > 127)) throw new SyntaxError('PLY header must be ASCII.')
  const elements: Element[] = []
  let format = ''
  for (const line of header.trim().split(/\r\n|\r|\n/u)) {
    const [keyword, ...parts] = line.trim().split(/\s+/u)
    if (keyword === 'format') {
      format = parts[0] ?? ''
      if (parts[1] !== '1.0') throw new SyntaxError('Only PLY version 1.0 is supported.')
    } else if (keyword === 'element') {
      const count = Number(parts[1])
      if (!Number.isSafeInteger(count) || count < 0 || count > data.byteLength) {
        throw new SyntaxError('PLY element count is invalid.')
      }
      elements.push({ name: parts[0] ?? '', count, properties: [] })
    } else if (keyword === 'property') {
      const element = elements.at(-1)
      if (element === undefined) throw new SyntaxError('PLY property has no element.')
      const property: Property = parts[0] === 'list'
        ? { countType: parts[1], type: parts[2] ?? '', name: parts[3] ?? '' }
        : { type: parts[0] ?? '', name: parts[1] ?? '' }
      if (!(property.type in scalarTypes) ||
          (property.countType !== undefined && !(property.countType in scalarTypes))) {
        throw new SyntaxError('PLY property has an unsupported scalar type.')
      }
      element.properties.push(property)
    }
  }
  if (!['ascii', 'binary_little_endian', 'binary_big_endian'].includes(format)) {
    throw new SyntaxError('PLY encoding is unsupported.')
  }
  const vertices = elements.filter((element) => element.name === 'vertex')
  if (vertices.length !== 1 || vertices[0]!.count === 0 ||
      !['x', 'y', 'z'].every((name) => vertices[0]!.properties.some((property) => property.name === name && property.countType === undefined))) {
    throw new SyntaxError('PLY must contain non-empty XYZ vertices.')
  }
  const vertexCount = vertices[0]!.count
  const view = new DataView(data)
  let offset = header.length
  const body = format === 'ascii' ? new TextDecoder().decode(bytes.subarray(offset)) : ''
  const tokens = /\S+/gu
  const read = (type: string): number => {
    let value: number
    if (format === 'ascii') {
      const token = tokens.exec(body)?.[0]
      if (token === undefined) throw new SyntaxError('PLY body is truncated.')
      value = Number(token)
    } else {
      const [size, method] = scalarTypes[type]!
      if (offset + size > data.byteLength) throw new SyntaxError('PLY binary body is truncated.')
      value = (view[method] as (offset: number, littleEndian?: boolean) => number).call(view, offset, format === 'binary_little_endian')
      offset += size
    }
    if (!Number.isFinite(value)) throw new SyntaxError('PLY values must be finite numbers.')
    return value
  }
  let hasFaces = false
  for (const element of elements) {
    if (element.count > 0 && element.properties.length === 0) {
      throw new SyntaxError('PLY element has no properties.')
    }
    const faceIndices = (property: Property): boolean => element.name === 'face' &&
      ['vertex_indices', 'vertex_index'].includes(property.name)
    if (element.name === 'face' && element.count > 0 &&
        !element.properties.some((property) => faceIndices(property) && property.countType !== undefined)) {
      throw new SyntaxError('PLY faces must declare vertex indices.')
    }
    for (let row = 0; row < element.count; row += 1) {
      for (const property of element.properties) {
        const count = property.countType === undefined ? 1 : read(property.countType)
        if (!Number.isSafeInteger(count) || count < 0 || count > data.byteLength) {
          throw new SyntaxError('PLY list length is invalid.')
        }
        if (faceIndices(property)) {
          if (count !== 3 && count !== 4) {
            throw new SyntaxError('PLY 仅支持三角面和四边面，请先将多边形三角化。')
          }
          hasFaces = true
        }
        for (let index = 0; index < count; index += 1) {
          const value = read(property.type)
          if (faceIndices(property) && (!Number.isSafeInteger(value) || value < 0 || value >= vertexCount)) {
            throw new SyntaxError('PLY face references an invalid vertex index.')
          }
        }
      }
    }
  }
  if (format === 'ascii' && tokens.exec(body) !== null) {
    throw new SyntaxError('PLY body contains undeclared data.')
  }
  if (format !== 'ascii' && offset !== data.byteLength) {
    throw new SyntaxError('PLY binary body contains undeclared data.')
  }
  return { hasFaces }
}
