import * as THREE from 'three'

export type TextPointCloudFormat = 'pcd' | 'xyz' | 'pts'
export const MAX_POINT_CLOUD_POINTS = 2_000_000
export const MAX_POINT_CLOUD_BYTES = 256 * 1024 * 1024
const CHUNK_POINTS = 8192
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu

interface Field {
  name: string
  size: number
  type: 'F' | 'I' | 'U'
  count: number
  offset: number
  column: number
}

interface PcdHeader {
  fields: Field[]
  count: number
  width: number
  height: number
  stride: number
  columns: number
  bodyOffset: number
  encoding: 'ascii' | 'binary' | 'binary_compressed'
  viewpoint: number[]
}

interface FieldMapping {
  name: string
  type: string
  size: number
  count: number
  attributes: string[]
  encoding: string
}

export interface ParsedPointCloud {
  geometry: THREE.BufferGeometry
  origin: [number, number, number]
  metadata: {
    format: TextPointCloudFormat
    pointCount: number
    encoding: string
    coordinateEncoding: string
    origin: [number, number, number]
    attributes: string[]
    fields: FieldMapping[]
    width?: number
    height?: number
    viewpoint?: number[]
  }
}

/** Yield to the event loop so cancellation and queue controls work during parsing. */
async function checkpoint(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  signal?.throwIfAborted()
}

function checkCount(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new SyntaxError('点云点数必须为正整数。')
  if (value > MAX_POINT_CLOUD_POINTS) throw new RangeError('点云超过 200 万点限制；请先分块后导入，不会自动丢弃点。')
  return value
}

function number(token: string | undefined): number {
  if (token === undefined || !decimal.test(token)) throw new SyntaxError('点云数值必须是有限的十进制数。')
  const value = Number(token)
  if (!Number.isFinite(value)) throw new SyntaxError('点云数值必须是有限的十进制数。')
  return value
}

function* lines(text: string): Generator<string> {
  const pattern = /[^\r\n]+/gu
  for (const match of text.matchAll(pattern)) {
    const line = match[0].trim()
    if (line.length > 16_384) throw new SyntaxError('点云文本单行超过 16 KiB。')
    if (line !== '' && !line.startsWith('#')) yield line
  }
}

function float(value: number): number {
  const rounded = Math.fround(value)
  if (!Number.isFinite(rounded)) throw new SyntaxError('点云数值超出渲染用 Float32 的范围。')
  return rounded
}

function pcdHeader(data: ArrayBuffer): PcdHeader {
  const bytes = new Uint8Array(data)
  const prefix = new TextDecoder().decode(bytes.subarray(0, 1024 * 1024))
  const end = /(?:^|\n)DATA[ \t]+(ascii|binary|binary_compressed)[ \t]*(?:\r?\n)/u.exec(prefix)
  if (end === null) throw new SyntaxError('PCD 缺少有效 DATA 行，或头部超过 1 MiB。')
  const bodyOffset = end.index + end[0].length
  const headerText = prefix.slice(0, bodyOffset)
  if ([...headerText].some((character) => character.charCodeAt(0) > 127)) throw new SyntaxError('PCD 头部必须为 ASCII。')
  const entries = new Map<string, string[]>()
  for (const source of lines(headerText)) {
    const [key, ...values] = source.replace(/#.*/u, '').trim().split(/\s+/u)
    if (key === undefined || entries.has(key)) throw new SyntaxError('PCD 头部包含重复字段。')
    if (!['VERSION', 'FIELDS', 'SIZE', 'TYPE', 'COUNT', 'WIDTH', 'HEIGHT', 'VIEWPOINT', 'POINTS', 'DATA'].includes(key)) {
      throw new SyntaxError(`PCD 不支持头部项 ${key}。`)
    }
    entries.set(key, values)
  }
  const scalar = (key: string, fallback?: number): number => {
    const values = entries.get(key)
    if (values === undefined && fallback !== undefined) return fallback
    if (values?.length !== 1) throw new SyntaxError(`PCD ${key} 必须包含一个数值。`)
    return number(values[0])
  }
  if (scalar('VERSION', 0.7) !== 0.7) throw new SyntaxError('仅支持 PCD 0.7。')
  const width = checkCount(scalar('WIDTH'))
  const height = checkCount(scalar('HEIGHT'))
  const count = checkCount(scalar('POINTS', width * height))
  if (width * height !== count) throw new SyntaxError('PCD POINTS 与 WIDTH × HEIGHT 不一致。')
  const names = entries.get('FIELDS') ?? []
  const sizes = entries.get('SIZE') ?? []
  const types = entries.get('TYPE') ?? []
  const counts = entries.get('COUNT') ?? names.map(() => '1')
  if (names.length < 3 || names.length > 64 || [sizes, types, counts].some((values) => values.length !== names.length)) {
    throw new SyntaxError('PCD FIELDS / SIZE / TYPE / COUNT 列数不一致，或超过 64 个字段。')
  }
  const used = new Set<string>()
  let stride = 0
  let columns = 0
  const fields = names.map((name, index): Field => {
    if (!/^[a-zA-Z][a-zA-Z0-9_]*$/u.test(name) || used.has(name.toLowerCase())) {
      throw new SyntaxError('PCD 字段名无效或重复。')
    }
    used.add(name.toLowerCase())
    const size = number(sizes[index])
    const type = types[index]
    const fieldCount = number(counts[index])
    if (!['F', 'I', 'U'].includes(type ?? '') ||
      !(type === 'F' ? [4, 8] : [1, 2, 4]).includes(size) ||
      !Number.isSafeInteger(fieldCount) || fieldCount < 1 || fieldCount > 64) {
      throw new SyntaxError(`PCD 字段 ${name} 的数值类型或 COUNT 不受支持。`)
    }
    if (size === 8 && !['x', 'y', 'z'].includes(name)) {
      throw new SyntaxError(`PCD 字段 ${name} 为 Float64；目前仅坐标支持 Float64，请先转换该属性。`)
    }
    const field = { name, size, type: type as Field['type'], count: fieldCount, offset: stride, column: columns }
    stride += size * fieldCount
    columns += fieldCount
    return field
  })
  if (columns > 64 || count * stride > MAX_POINT_CLOUD_BYTES) throw new RangeError('PCD 解压后数据超出 256 MiB 或每点 64 个分量限制。')
  for (const name of ['x', 'y', 'z']) {
    if (fields.find((field) => field.name === name)?.count !== 1) throw new SyntaxError('PCD 必须包含标量 x、y、z 坐标。')
  }
  const normals = fields.filter((field) => ['normal_x', 'normal_y', 'normal_z'].includes(field.name))
  if (normals.length !== 0 && (normals.length !== 3 || normals.some((field) => field.count !== 1))) {
    throw new SyntaxError('PCD 法线必须同时包含标量 normal_x、normal_y、normal_z。')
  }
  const colors = fields.filter((field) => ['rgb', 'rgba'].includes(field.name))
  if (colors.length > 1 || colors.some((field) => field.count !== 1 || field.size !== 4)) {
    throw new SyntaxError('PCD rgb / rgba 必须为单个 32 位打包颜色字段。')
  }
  const separateColors = fields.filter((field) => ['r', 'g', 'b'].includes(field.name))
  if (colors.length === 0 && separateColors.length !== 0 &&
    (separateColors.length !== 3 || separateColors.some((field) => field.count !== 1))) {
    throw new SyntaxError('PCD 分离 RGB 颜色必须同时包含标量 r、g、b。')
  }
  const viewpoint = (entries.get('VIEWPOINT') ?? ['0', '0', '0', '1', '0', '0', '0']).map(number)
  if (viewpoint.length !== 7) throw new SyntaxError('PCD VIEWPOINT 必须包含 7 个有限数值。')
  return { fields, count, width, height, stride, columns, bodyOffset, encoding: end[1] as PcdHeader['encoding'], viewpoint }
}

async function decompressLzf(input: Uint8Array, length: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const output = new Uint8Array(length)
  let source = 0
  let target = 0
  let nextYield = 1024 * 1024
  while (source < input.length) {
    const control = input[source++]!
    if (control < 32) {
      const count = control + 1
      if (source + count > input.length || target + count > length) throw new SyntaxError('PCD LZF 压缩数据截断或长度无效。')
      output.set(input.subarray(source, source + count), target)
      source += count
      target += count
    } else {
      let count = control >> 5
      let reference = target - ((control & 31) << 8) - 1
      if (count === 7) {
        if (source >= input.length) throw new SyntaxError('PCD LZF 压缩数据截断。')
        count += input[source++]!
      }
      if (source >= input.length) throw new SyntaxError('PCD LZF 压缩数据截断。')
      reference -= input[source++]!
      count += 2
      if (reference < 0 || target + count > length) throw new SyntaxError('PCD LZF 回溯引用无效。')
      for (let index = 0; index < count; index += 1) output[target++] = output[reference++]!
    }
    if (target >= nextYield) {
      await checkpoint(signal)
      nextYield = target + 1024 * 1024
    }
  }
  if (target !== length) throw new SyntaxError('PCD LZF 解压长度与头部不一致。')
  return output
}

function readBinary(view: DataView, offset: number, field: Field): number {
  if (field.type === 'F') return field.size === 8 ? view.getFloat64(offset, true) : view.getFloat32(offset, true)
  if (field.type === 'I') {
    if (field.size === 1) return view.getInt8(offset)
    if (field.size === 2) return view.getInt16(offset, true)
    return view.getInt32(offset, true)
  }
  if (field.size === 1) return view.getUint8(offset)
  if (field.size === 2) return view.getUint16(offset, true)
  return view.getUint32(offset, true)
}

function validateScalar(value: number, field: Field): void {
  if (!Number.isFinite(value)) throw new SyntaxError(`PCD ${field.name} 包含非有限数值。`)
  if (field.type === 'F') {
    if (field.size === 4) float(value)
    return
  }
  const minimum = field.type === 'I' ? -(2 ** (field.size * 8 - 1)) : 0
  const maximum = field.type === 'I' ? 2 ** (field.size * 8 - 1) - 1 : 2 ** (field.size * 8) - 1
  if (!Number.isInteger(value) || value < minimum || value > maximum) throw new SyntaxError(`PCD ${field.name} 超出声明的整数类型范围。`)
}

class CloudBuilder {
  readonly geometry = new THREE.BufferGeometry()
  readonly origin: [number, number, number] = [0, 0, 0]
  readonly mappings: FieldMapping[] = []
  private readonly position: Float32Array
  private readonly color?: Float32Array
  private readonly normal?: Float32Array
  private readonly colorValue = new THREE.Color()
  private readonly normalValue = new THREE.Vector3()
  private readonly custom = new Map<string, THREE.BufferAttribute[]>()
  private bytes = 0

  constructor(readonly count: number, readonly fields: Field[], readonly colorSize: number) {
    this.position = this.allocate(3)
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.position, 3))
    if (colorSize > 0) {
      this.color = this.allocate(colorSize)
      this.geometry.setAttribute('color', new THREE.BufferAttribute(this.color, colorSize))
    }
    if (fields.some((field) => field.name === 'normal_x')) {
      this.normal = this.allocate(3)
      this.geometry.setAttribute('normal', new THREE.BufferAttribute(this.normal, 3))
    }
    for (const field of fields) {
      if (['x', 'y', 'z', 'rgb', 'rgba'].includes(field.name)) {
        this.mappings.push({ name: field.name, type: field.type, size: field.size, count: field.count,
          attributes: [['rgb', 'rgba'].includes(field.name) ? 'color' : 'position'],
          encoding: ['rgb', 'rgba'].includes(field.name) ? 'packed-srgb-to-linear' : 'local-float32-plus-origin' })
        continue
      }
      if (colorSize > 0 && !fields.some((candidate) => ['rgb', 'rgba'].includes(candidate.name)) && ['r', 'g', 'b'].includes(field.name)) {
        this.mappings.push({ name: field.name, type: field.type, size: field.size, count: field.count, attributes: ['color'], encoding: 'srgb-byte-to-linear' })
        continue
      }
      const prefix = ['intensity', 'label'].includes(field.name) ? `_${field.name}` : `_pcd_${field.name.toLowerCase()}`
      const names: string[] = []
      const attributes: THREE.BufferAttribute[] = []
      for (let component = 0; component < field.count; component += 1) {
        const name = field.count === 1 ? prefix : `${prefix}_${component}`
        const split32 = field.type !== 'F' && field.size === 4
        for (const suffix of split32 ? ['_low', '_high'] : ['']) {
          const attributeName = `${name}${suffix}`
          if (this.geometry.hasAttribute(attributeName)) throw new SyntaxError('PCD 属性名称发生冲突。')
          this.budget(count * (split32 ? 2 : field.type === 'U' ? field.size : 4))
          const array = split32 || (field.type === 'U' && field.size === 2) ? new Uint16Array(count)
            : field.type === 'U' && field.size === 1 ? new Uint8Array(count) : new Float32Array(count)
          const attribute = new THREE.BufferAttribute(array, 1)
          this.geometry.setAttribute(attributeName, attribute)
          names.push(attributeName)
          attributes.push(attribute)
        }
      }
      this.custom.set(field.name, attributes)
      this.mappings.push({ name: field.name, type: field.type, size: field.size, count: field.count, attributes: names,
        encoding: field.type !== 'F' && field.size === 4
          ? field.type === 'I' ? 'signed-int32-twos-complement-low16-high16' : 'unsigned-int32-low16-high16'
          : 'scalar-components' })
    }
  }

  private budget(bytes: number): void {
    this.bytes += bytes
    if (this.bytes > MAX_POINT_CLOUD_BYTES) throw new RangeError('点云渲染属性超出 256 MiB 限制。')
  }

  private allocate(size: number): Float32Array {
    this.budget(this.count * size * 4)
    return new Float32Array(this.count * size)
  }

  write(row: number, read: (name: string, component?: number) => number, rgba?: number): void {
    const coordinates = [read('x'), read('y'), read('z')]
    coordinates.forEach((value, component) => {
      if (!Number.isFinite(value)) throw new SyntaxError('点云坐标必须为有限数值。')
      if (row === 0) this.origin[component] = value
      this.position[row * 3 + component] = float(value - this.origin[component]!)
    })
    if (this.color !== undefined) {
      const rgb = rgba === undefined ? [read('r'), read('g'), read('b')] : [(rgba >>> 16) & 255, (rgba >>> 8) & 255, rgba & 255]
      if (rgb.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) throw new SyntaxError('点云 RGB 颜色必须为 0–255 的整数。')
      this.colorValue.setRGB(rgb[0]! / 255, rgb[1]! / 255, rgb[2]! / 255, THREE.SRGBColorSpace)
      this.color.set([this.colorValue.r, this.colorValue.g, this.colorValue.b], row * this.colorSize)
      if (this.colorSize === 4) this.color[row * 4 + 3] = ((rgba! >>> 24) & 255) / 255
    }
    if (this.normal !== undefined) {
      const normal = this.normalValue.set(read('normal_x'), read('normal_y'), read('normal_z'))
      // glTF NORMAL requires unit vectors. Preserve the original values in custom
      // attributes as well, including zero normals with no usable orientation.
      if (normal.lengthSq() === 0) normal.set(1, 0, 0)
      else normal.normalize()
      normal.toArray(this.normal, row * 3)
    }
    for (const field of this.fields) {
      const attributes = this.custom.get(field.name)
      if (attributes === undefined) continue
      for (let component = 0; component < field.count; component += 1) {
        const value = read(field.name, component)
        validateScalar(value, field)
        if (field.type !== 'F' && field.size === 4) {
          attributes[component * 2]!.setX(row, value & 0xffff)
          attributes[component * 2 + 1]!.setX(row, value >>> 16)
        } else {
          attributes[component]!.setX(row, value)
        }
      }
    }
  }

  finish(format: TextPointCloudFormat, encoding: string): ParsedPointCloud {
    this.geometry.computeBoundingBox()
    this.geometry.computeBoundingSphere()
    return {
      geometry: this.geometry, origin: this.origin,
      metadata: { format, pointCount: this.count, encoding, coordinateEncoding: 'local-float32-plus-origin',
        origin: this.origin, attributes: Object.keys(this.geometry.attributes), fields: this.mappings },
    }
  }
}

async function parsePcd(data: ArrayBuffer, signal?: AbortSignal): Promise<ParsedPointCloud> {
  const header = pcdHeader(data)
  let body = new Uint8Array(data, header.bodyOffset)
  if (header.encoding === 'binary_compressed') {
    if (body.byteLength < 8) throw new SyntaxError('PCD 压缩长度头部截断。')
    const size = new DataView(body.buffer, body.byteOffset, body.byteLength)
    if (size.getUint32(0, true) !== body.byteLength - 8 || size.getUint32(4, true) !== header.count * header.stride) {
      throw new SyntaxError('PCD 压缩长度与头部或实际文件不一致。')
    }
    body = await decompressLzf(body.subarray(8), header.count * header.stride, signal)
  } else if (header.encoding === 'binary' && body.byteLength !== header.count * header.stride) {
    throw new SyntaxError('PCD 二进制长度与点数不一致，可能存在截断或额外数据。')
  }
  const color = header.fields.find((field) => ['rgb', 'rgba'].includes(field.name))
  const builder = new CloudBuilder(header.count, header.fields, color === undefined
    ? header.fields.some((field) => field.name === 'r') ? 3 : 0 : color.name === 'rgba' ? 4 : 3)
  try {
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength)
    const fieldMap = new Map(header.fields.map((field) => [field.name, field]))
    const tokens = header.encoding === 'ascii' ? lines(new TextDecoder('utf-8', { fatal: true }).decode(body)) : undefined
    const packed = new DataView(new ArrayBuffer(4))
    for (let row = 0; row < header.count; row += 1) {
      if (row % CHUNK_POINTS === 0) await checkpoint(signal)
      const line = tokens?.next()
      if (line?.done) throw new SyntaxError('PCD ASCII 点数不足。')
      const values = line?.value?.split(/\s+/u)
      if (values !== undefined && values.length !== header.columns) throw new SyntaxError('PCD ASCII 行列数与 COUNT 不一致。')
      const byteOffset = (field: Field, component: number): number => header.encoding === 'binary_compressed'
        ? header.count * field.offset + row * field.size * field.count + component * field.size
        : row * header.stride + field.offset + component * field.size
      const read = (name: string, component = 0): number => {
        const field = fieldMap.get(name)!
        const value = values === undefined ? readBinary(view, byteOffset(field, component), field) : number(values[field.column + component])
        validateScalar(value, field)
        return value
      }
      let rgba: number | undefined
      if (color !== undefined) {
        if (values === undefined) rgba = view.getUint32(byteOffset(color, 0), true)
        else if (color.type === 'F') {
          packed.setFloat32(0, read(color.name), true)
          rgba = packed.getUint32(0, true)
        } else rgba = read(color.name) >>> 0
      }
      builder.write(row, read, rgba)
    }
    if (tokens !== undefined && !tokens.next().done) throw new SyntaxError('PCD ASCII 包含额外点数据。')
    signal?.throwIfAborted()
    const result = builder.finish('pcd', header.encoding)
    Object.assign(result.metadata, { width: header.width, height: header.height, viewpoint: header.viewpoint })
    return result
  } catch (error) {
    builder.geometry.dispose()
    throw error
  }
}

async function parseText(data: ArrayBuffer, format: 'xyz' | 'pts', signal?: AbortSignal): Promise<ParsedPointCloud> {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(data)
  let count = 0
  let width = 0
  let expected: number | undefined
  for (const line of lines(text)) {
    if (format === 'pts' && expected === undefined) {
      expected = checkCount(number(line))
      continue
    }
    const columns = line.split(/\s+/u).length
    if (width === 0) width = columns
    if (columns !== width || !(format === 'xyz' ? [3, 6] : [3, 4, 6, 7]).includes(columns)) {
      throw new SyntaxError(format === 'xyz' ? 'XYZ 每行必须保持一致的 XYZ 或 XYZRGB 列布局。' : 'PTS 每行必须保持一致的 XYZ、XYZI、XYZRGB 或 XYZIRGB 列布局。')
    }
    count += 1
    if (count % CHUNK_POINTS === 0) await checkpoint(signal)
    checkCount(count)
  }
  checkCount(count)
  if (expected !== undefined && count !== expected) throw new SyntaxError('PTS 实际点数与首行声明不一致。')
  const intensity = width === 4 || width === 7
  const names = ['x', 'y', 'z', ...(intensity ? ['intensity'] : []), ...(width >= 6 ? ['r', 'g', 'b'] : [])]
  const fields: Field[] = names.map((name, column) => ({ name, type: 'F', count: 1, size: 4, offset: column * 4, column }))
  const builder = new CloudBuilder(count, fields, width >= 6 ? 3 : 0)
  try {
    let row = 0
    let skipCount = format === 'pts'
    for (const line of lines(text)) {
      if (skipCount) { skipCount = false; continue }
      if (row % CHUNK_POINTS === 0) await checkpoint(signal)
      const values = line.split(/\s+/u).map(number)
      builder.write(row++, (name) => values[names.indexOf(name)]!)
    }
    signal?.throwIfAborted()
    return builder.finish(format, 'ascii')
  } catch (error) {
    builder.geometry.dispose()
    throw error
  }
}

export async function parsePointCloud(data: ArrayBuffer, format: TextPointCloudFormat, signal?: AbortSignal): Promise<ParsedPointCloud> {
  signal?.throwIfAborted()
  if (data.byteLength > MAX_POINT_CLOUD_BYTES) throw new RangeError('点云文件超过 256 MiB；请先分块后导入。')
  if (data.byteLength === 0) throw new SyntaxError('点云文件为空。')
  return format === 'pcd' ? parsePcd(data, signal) : parseText(data, format, signal)
}
