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

function validateArray(
  input: unknown[],
  path: string,
  ancestors: WeakSet<object>,
  issues: UserDataValidationIssue[],
  depth: number,
): void {
  if (exceedsMaximumDepth(path, depth, issues)) {
    return
  }

  if (Object.getPrototypeOf(input) !== Array.prototype) {
    addIssue(
      issues,
      path,
      'NON_PLAIN_OBJECT',
      'error',
      'Arrays must use the current realm Array.prototype.',
    )
    return
  }

  for (const symbolKey of Object.getOwnPropertySymbols(input)) {
    addIssue(
      issues,
      `${path}[${String(symbolKey)}]`,
      'UNSUPPORTED_TYPE',
      'error',
      'Symbol keys are not valid JSON properties.',
    )
  }

  for (const key of Object.getOwnPropertyNames(input)) {
    if (key === 'length') {
      continue
    }
    if (!ARRAY_INDEX.test(key) || Number(key) >= input.length) {
      addIssue(
        issues,
        propertyPath(path, key),
        'UNSUPPORTED_TYPE',
        'error',
        'Named array properties are not valid JSON.',
      )
    }
  }

  for (let index = 0; index < input.length; index += 1) {
    const itemPath = `${path}[${index}]`
    if (!Object.prototype.hasOwnProperty.call(input, index)) {
      addIssue(
        issues,
        itemPath,
        'SPARSE_ARRAY',
        'error',
        'Sparse arrays are not valid JSON.',
      )
      continue
    }

    const descriptor = Object.getOwnPropertyDescriptor(input, String(index))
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
      continue
    }

    validateValue(descriptor.value, itemPath, ancestors, issues, depth + 1)
  }
}

function validateObject(
  input: Record<string, unknown>,
  path: string,
  ancestors: WeakSet<object>,
  issues: UserDataValidationIssue[],
  depth: number,
): void {
  if (exceedsMaximumDepth(path, depth, issues)) {
    return
  }

  const prototype = Object.getPrototypeOf(input)
  if (prototype !== Object.prototype && prototype !== null) {
    addIssue(
      issues,
      path,
      'NON_PLAIN_OBJECT',
      'error',
      'Expected an object with Object.prototype or a null prototype.',
    )
    return
  }

  for (const symbolKey of Object.getOwnPropertySymbols(input)) {
    addIssue(
      issues,
      `${path}[${String(symbolKey)}]`,
      'UNSUPPORTED_TYPE',
      'error',
      'Symbol keys are not valid JSON properties.',
    )
  }

  for (const key of Object.getOwnPropertyNames(input)) {
    const itemPath = propertyPath(path, key)
    const descriptor = Object.getOwnPropertyDescriptor(input, key)

    if (key === '__proto__') {
      addIssue(
        issues,
        itemPath,
        'DANGEROUS_KEY',
        'error',
        'Own __proto__ properties are not allowed.',
      )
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
      continue
    }

    validateValue(descriptor.value, itemPath, ancestors, issues, depth + 1)
  }
}

function validateValue(
  input: unknown,
  path: string,
  ancestors: WeakSet<object>,
  issues: UserDataValidationIssue[],
  depth: number,
): void {
  if (exceedsMaximumDepth(path, depth, issues)) {
    return
  }

  if (input === null) {
    return
  }

  switch (typeof input) {
    case 'string':
    case 'boolean':
      return
    case 'number':
      if (!Number.isFinite(input)) {
        addIssue(
          issues,
          path,
          'NON_FINITE_NUMBER',
          'error',
          'Numbers must be finite.',
        )
      }
      return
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
      return
    case 'object': {
      if (ancestors.has(input)) {
        addIssue(
          issues,
          path,
          'CIRCULAR_REFERENCE',
          'error',
          'Circular references are not valid JSON.',
        )
        return
      }

      ancestors.add(input)
      try {
        if (Array.isArray(input)) {
          validateArray(input, path, ancestors, issues, depth)
        } else {
          validateObject(
            input as Record<string, unknown>,
            path,
            ancestors,
            issues,
            depth,
          )
        }
      } finally {
        ancestors.delete(input)
      }
    }
  }
}

function validate(input: unknown): UserDataValidationIssue[] {
  const issues: UserDataValidationIssue[] = []

  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    addIssue(
      issues,
      '$',
      'ROOT_NOT_OBJECT',
      'error',
      'userData root must be a plain object.',
    )
    return issues
  }

  const prototype = Object.getPrototypeOf(input)
  if (prototype !== Object.prototype && prototype !== null) {
    addIssue(
      issues,
      '$',
      'NON_PLAIN_OBJECT',
      'error',
      'userData root must use Object.prototype or a null prototype.',
    )
    return issues
  }

  const ancestors = new WeakSet<object>([input])
  validateObject(
    input as Record<string, unknown>,
    '$',
    ancestors,
    issues,
    0,
  )
  return issues
}

function snapshotFailure(path: string): never {
  throw new UserDataValidationError([
    {
      path,
      code: 'UNSUPPORTED_TYPE',
      severity: 'error',
      message: 'userData changed after validation.',
    },
  ])
}

function createSafeSnapshot(input: unknown, path: string): JsonValue {
  if (input === null) {
    return null
  }

  switch (typeof input) {
    case 'string':
    case 'boolean':
    case 'number':
      return input
    case 'object': {
      if (Array.isArray(input)) {
        const snapshot: JsonValue[] = []
        for (let index = 0; index < input.length; index += 1) {
          const itemPath = `${path}[${index}]`
          const descriptor = Object.getOwnPropertyDescriptor(
            input,
            String(index),
          )
          if (
            descriptor === undefined ||
            !('value' in descriptor) ||
            !descriptor.enumerable
          ) {
            return snapshotFailure(itemPath)
          }
          Object.defineProperty(snapshot, String(index), {
            configurable: true,
            enumerable: true,
            value: createSafeSnapshot(descriptor.value, itemPath),
            writable: true,
          })
        }
        Object.defineProperty(snapshot, 'toJSON', {
          configurable: false,
          enumerable: false,
          value: undefined,
          writable: false,
        })
        return snapshot
      }

      const snapshot = Object.create(null) as JsonObject
      for (const key of Object.getOwnPropertyNames(input)) {
        const itemPath = propertyPath(path, key)
        const descriptor = Object.getOwnPropertyDescriptor(input, key)
        if (
          descriptor === undefined ||
          !('value' in descriptor) ||
          !descriptor.enumerable
        ) {
          return snapshotFailure(itemPath)
        }
        Object.defineProperty(snapshot, key, {
          configurable: true,
          enumerable: true,
          value: createSafeSnapshot(descriptor.value, itemPath),
          writable: true,
        })
      }
      return snapshot
    }
    default:
      return snapshotFailure(path)
  }
}

function normalize(input: unknown): JsonObject {
  const issues = validate(input)
  if (issues.some((issue) => issue.severity === 'error')) {
    throw new UserDataValidationError(issues)
  }

  const safeSnapshot = createSafeSnapshot(input, '$')
  const serialized = JSON.stringify(safeSnapshot)
  if (serialized === undefined) {
    return snapshotFailure('$')
  }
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
