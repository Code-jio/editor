import {
  UserDataValidationError,
  type UserDataValidationCode,
  type UserDataValidationIssue,
} from '@/types/errors'
import type { JsonObject, JsonValue } from '@/types/json'

const IDENTIFIER_PROPERTY = /^[A-Za-z_$][A-Za-z0-9_$]*$/u
const ARRAY_INDEX = /^(0|[1-9]\d*)$/u

export const MAX_USER_DATA_DEPTH = 256

function quotePathProperty(property: string): string {
  let escaped = ''
  for (const character of property) {
    switch (character) {
      case '"':
        escaped += '\\"'
        break
      case '\\':
        escaped += '\\\\'
        break
      case '\b':
        escaped += '\\b'
        break
      case '\f':
        escaped += '\\f'
        break
      case '\n':
        escaped += '\\n'
        break
      case '\r':
        escaped += '\\r'
        break
      case '\t':
        escaped += '\\t'
        break
      default:
        escaped +=
          character.charCodeAt(0) <= 0x1f
            ? `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
            : character
    }
  }
  return `"${escaped}"`
}

function propertyPath(path: string, property: string): string {
  return property !== '__proto__' && IDENTIFIER_PROPERTY.test(property)
    ? `${path}.${property}`
    : `${path}[${quotePathProperty(property)}]`
}

function addIssue(
  issues: UserDataValidationIssue[],
  path: string,
  code: UserDataValidationCode,
  severity: UserDataValidationIssue['severity'],
  message: string,
): void {
  issues.push({ path, code, severity, message })
}

function exceedsMaximumDepth(
  path: string,
  depth: number,
  issues: UserDataValidationIssue[],
): boolean {
  if (depth <= MAX_USER_DATA_DEPTH) {
    return false
  }

  addIssue(
    issues,
    path,
    'UNSUPPORTED_TYPE',
    'error',
    `userData depth exceeds the maximum of ${MAX_USER_DATA_DEPTH}.`,
  )
  return true
}

const NO_SNAPSHOT = Symbol('NO_SNAPSHOT')

type SnapshotValue = JsonValue | typeof NO_SNAPSHOT

interface CapturedProperty {
  readonly key: string | symbol
  readonly descriptor: PropertyDescriptor | undefined
  readonly failed: boolean
}

interface InspectionResult {
  readonly issues: UserDataValidationIssue[]
  readonly snapshot: JsonObject | typeof NO_SNAPSHOT
}

function addInspectionFailure(
  issues: UserDataValidationIssue[],
  path: string,
  operation: string,
): void {
  addIssue(
    issues,
    path,
    'UNSUPPORTED_TYPE',
    'error',
    `Unable to safely inspect userData ${operation}.`,
  )
}

function keyPath(path: string, key: string | symbol): string {
  return typeof key === 'symbol'
    ? `${path}[${String(key)}]`
    : propertyPath(path, key)
}

function captureOwnProperties(
  input: object,
  path: string,
  issues: UserDataValidationIssue[],
): CapturedProperty[] | undefined {
  let keys: (string | symbol)[]
  try {
    keys = Reflect.ownKeys(input)
  } catch {
    addInspectionFailure(issues, path, 'own keys')
    return undefined
  }

  return keys.map((key) => {
    try {
      const descriptor = Reflect.getOwnPropertyDescriptor(input, key)
      if (descriptor === undefined) {
        addInspectionFailure(issues, keyPath(path, key), 'property descriptor')
        return { key, descriptor, failed: true }
      }
      return { key, descriptor, failed: false }
    } catch {
      addInspectionFailure(issues, keyPath(path, key), 'property descriptor')
      return { key, descriptor: undefined, failed: true }
    }
  })
}

function inspectArray(
  input: object,
  path: string,
  ancestors: WeakSet<object>,
  issues: UserDataValidationIssue[],
  depth: number,
): SnapshotValue {
  let prototype: object | null
  try {
    prototype = Reflect.getPrototypeOf(input)
  } catch {
    addInspectionFailure(issues, path, 'prototype')
    return NO_SNAPSHOT
  }

  if (prototype !== Array.prototype) {
    addIssue(
      issues,
      path,
      'NON_PLAIN_OBJECT',
      'error',
      'Arrays must use the current realm Array.prototype.',
    )
    return NO_SNAPSHOT
  }

  const properties = captureOwnProperties(input, path, issues)
  if (properties === undefined) {
    return NO_SNAPSHOT
  }

  const lengthProperty = properties.find(({ key }) => key === 'length')
  if (lengthProperty === undefined) {
    addInspectionFailure(issues, `${path}.length`, 'array length')
    return NO_SNAPSHOT
  }

  if (lengthProperty.failed) {
    return NO_SNAPSHOT
  }

  const lengthDescriptor = lengthProperty.descriptor
  if (
    lengthDescriptor === undefined ||
    !('value' in lengthDescriptor) ||
    lengthDescriptor.enumerable ||
    typeof lengthDescriptor.value !== 'number' ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0 ||
    lengthDescriptor.value > 0xffff_ffff
  ) {
    addInspectionFailure(issues, `${path}.length`, 'array length')
    return NO_SNAPSHOT
  }

  const length = lengthDescriptor.value
  const entries = new Map<number, CapturedProperty>()
  let valid = true

  for (const property of properties) {
    if (property.key === 'length') {
      continue
    }

    if (typeof property.key === 'symbol') {
      addIssue(
        issues,
        keyPath(path, property.key),
        'UNSUPPORTED_TYPE',
        'error',
        'Symbol keys are not valid JSON properties.',
      )
      valid = false
      continue
    }

    if (!ARRAY_INDEX.test(property.key) || Number(property.key) >= length) {
      addIssue(
        issues,
        propertyPath(path, property.key),
        'UNSUPPORTED_TYPE',
        'error',
        'Named array properties are not valid JSON.',
      )
      valid = false
      continue
    }

    entries.set(Number(property.key), property)
  }

  const snapshot: JsonValue[] = []
  for (let index = 0; index < length; index += 1) {
    const itemPath = `${path}[${index}]`
    const property = entries.get(index)
    if (property === undefined) {
      addIssue(
        issues,
        itemPath,
        'SPARSE_ARRAY',
        'error',
        'Sparse arrays are not valid JSON.',
      )
      valid = false
      continue
    }

    if (property.failed) {
      valid = false
      continue
    }

    const descriptor = property.descriptor
    if (
      descriptor === undefined ||
      !('value' in descriptor) ||
      !descriptor.enumerable
    ) {
      addIssue(
        issues,
        itemPath,
        'UNSUPPORTED_TYPE',
        'error',
        'Array entries must be enumerable data properties.',
      )
      valid = false
      continue
    }

    const itemSnapshot = inspectValue(
      descriptor.value,
      itemPath,
      ancestors,
      issues,
      depth + 1,
    )
    if (itemSnapshot === NO_SNAPSHOT) {
      valid = false
      continue
    }

    Object.defineProperty(snapshot, String(index), {
      configurable: true,
      enumerable: true,
      value: itemSnapshot,
      writable: true,
    })
  }

  Object.defineProperty(snapshot, 'toJSON', {
    configurable: false,
    enumerable: false,
    value: undefined,
    writable: false,
  })
  return valid ? snapshot : NO_SNAPSHOT
}

function inspectObject(
  input: object,
  path: string,
  ancestors: WeakSet<object>,
  issues: UserDataValidationIssue[],
  depth: number,
): SnapshotValue {
  let prototype: object | null
  try {
    prototype = Reflect.getPrototypeOf(input)
  } catch {
    addInspectionFailure(issues, path, 'prototype')
    return NO_SNAPSHOT
  }

  if (prototype !== Object.prototype && prototype !== null) {
    addIssue(
      issues,
      path,
      'NON_PLAIN_OBJECT',
      'error',
      'Expected an object with Object.prototype or a null prototype.',
    )
    return NO_SNAPSHOT
  }

  const properties = captureOwnProperties(input, path, issues)
  if (properties === undefined) {
    return NO_SNAPSHOT
  }

  const snapshot = Object.create(null) as JsonObject
  let valid = true

  for (const property of properties) {
    const itemPath = keyPath(path, property.key)
    if (typeof property.key === 'symbol') {
      addIssue(
        issues,
        itemPath,
        'UNSUPPORTED_TYPE',
        'error',
        'Symbol keys are not valid JSON properties.',
      )
      valid = false
      continue
    }

    const key = property.key
    if (key === '__proto__') {
      addIssue(
        issues,
        itemPath,
        'DANGEROUS_KEY',
        'error',
        'Own __proto__ properties are not allowed.',
      )
      valid = false
    }

    if (key === 'gltfExtensions') {
      addIssue(
        issues,
        itemPath,
        'GLTF_EXTENSIONS_PRESENT',
        'warning',
        'gltfExtensions is preserved as metadata, not exported as an extension.',
      )
    }

    if (property.failed) {
      valid = false
      continue
    }

    const descriptor = property.descriptor
    if (
      descriptor === undefined ||
      !('value' in descriptor) ||
      !descriptor.enumerable
    ) {
      addIssue(
        issues,
        itemPath,
        'UNSUPPORTED_TYPE',
        'error',
        'Object entries must be enumerable data properties.',
      )
      valid = false
      continue
    }

    const itemSnapshot = inspectValue(
      descriptor.value,
      itemPath,
      ancestors,
      issues,
      depth + 1,
    )
    if (itemSnapshot === NO_SNAPSHOT) {
      valid = false
      continue
    }

    if (key !== '__proto__') {
      Object.defineProperty(snapshot, key, {
        configurable: true,
        enumerable: true,
        value: itemSnapshot,
        writable: true,
      })
    }
  }

  return valid ? snapshot : NO_SNAPSHOT
}

function inspectValue(
  input: unknown,
  path: string,
  ancestors: WeakSet<object>,
  issues: UserDataValidationIssue[],
  depth: number,
): SnapshotValue {
  if (exceedsMaximumDepth(path, depth, issues)) {
    return NO_SNAPSHOT
  }

  if (input === null) {
    return null
  }

  switch (typeof input) {
    case 'string':
    case 'boolean':
      return input
    case 'number':
      if (!Number.isFinite(input)) {
        addIssue(
          issues,
          path,
          'NON_FINITE_NUMBER',
          'error',
          'Numbers must be finite.',
        )
        return NO_SNAPSHOT
      }
      return input
    case 'bigint':
    case 'function':
    case 'symbol':
    case 'undefined':
      addIssue(
        issues,
        path,
        'UNSUPPORTED_TYPE',
        'error',
        `${typeof input} values are not valid JSON.`,
      )
      return NO_SNAPSHOT
    case 'object': {
      if (ancestors.has(input)) {
        addIssue(
          issues,
          path,
          'CIRCULAR_REFERENCE',
          'error',
          'Circular references are not valid JSON.',
        )
        return NO_SNAPSHOT
      }

      let isArray: boolean
      try {
        isArray = Array.isArray(input)
      } catch {
        addInspectionFailure(issues, path, 'object type')
        return NO_SNAPSHOT
      }

      ancestors.add(input)
      try {
        return isArray
          ? inspectArray(input, path, ancestors, issues, depth)
          : inspectObject(input, path, ancestors, issues, depth)
      } finally {
        ancestors.delete(input)
      }
    }
  }

  return NO_SNAPSHOT
}

function inspectAndSnapshot(input: unknown): InspectionResult {
  const issues: UserDataValidationIssue[] = []

  if (input === null || typeof input !== 'object') {
    addIssue(
      issues,
      '$',
      'ROOT_NOT_OBJECT',
      'error',
      'userData root must be a plain object.',
    )
    return { issues, snapshot: NO_SNAPSHOT }
  }

  let isArray: boolean
  try {
    isArray = Array.isArray(input)
  } catch {
    addInspectionFailure(issues, '$', 'root object type')
    return { issues, snapshot: NO_SNAPSHOT }
  }

  if (isArray) {
    addIssue(
      issues,
      '$',
      'ROOT_NOT_OBJECT',
      'error',
      'userData root must be a plain object.',
    )
    return { issues, snapshot: NO_SNAPSHOT }
  }

  const ancestors = new WeakSet<object>([input])
  const snapshot = inspectObject(input, '$', ancestors, issues, 0)
  return {
    issues,
    snapshot: snapshot === NO_SNAPSHOT ? NO_SNAPSHOT : (snapshot as JsonObject),
  }
}

function validate(input: unknown): UserDataValidationIssue[] {
  return inspectAndSnapshot(input).issues
}

function normalize(input: unknown): JsonObject {
  const inspection = inspectAndSnapshot(input)
  if (
    inspection.snapshot === NO_SNAPSHOT ||
    inspection.issues.some((issue) => issue.severity === 'error')
  ) {
    throw new UserDataValidationError(inspection.issues)
  }

  const serialized = JSON.stringify(inspection.snapshot)
  const normalized = JSON.parse(serialized) as unknown
  return normalized as JsonObject
}

function clone(input: unknown): JsonObject {
  return normalize(input)
}

function equalValues(left: JsonValue, right: JsonValue): boolean {
  if (
    left === null ||
    right === null ||
    typeof left !== 'object' ||
    typeof right !== 'object'
  ) {
    return left === right
  }

  const leftIsArray = Array.isArray(left)
  const rightIsArray = Array.isArray(right)
  if (leftIsArray !== rightIsArray) {
    return false
  }

  if (leftIsArray && rightIsArray) {
    return (
      left.length === right.length &&
      left.every((value, index) => equalValues(value, right[index]))
    )
  }

  const leftObject = left as JsonObject
  const rightObject = right as JsonObject
  const leftKeys = Object.keys(leftObject)
  const rightKeys = Object.keys(rightObject)
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(rightObject, key) &&
        equalValues(leftObject[key], rightObject[key]),
    )
  )
}

function equals(left: JsonObject, right: JsonObject): boolean {
  return equalValues(normalize(left), normalize(right))
}

export interface UserDataCodec {
  validate(input: unknown): UserDataValidationIssue[]
  normalize(input: unknown): JsonObject
  clone(input: unknown): JsonObject
  equals(left: JsonObject, right: JsonObject): boolean
}

export const userDataCodec: UserDataCodec = Object.freeze({
  clone,
  equals,
  normalize,
  validate,
})
