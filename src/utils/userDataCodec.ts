import { UserDataValidationError } from '@/types/errors'
import type { EditorWarning } from '@/types/editor'
import type { JsonObject, JsonValue } from '@/types/json'

export interface UserDataCodecOptions {
  readonly warn?: (warning: EditorWarning) => void
}

const IDENTIFIER_PROPERTY = /^[A-Za-z_$][A-Za-z0-9_$]*$/u

function propertyPath(path: string, property: string): string {
  return IDENTIFIER_PROPERTY.test(property)
    ? `${path}.${property}`
    : `${path}[${JSON.stringify(property)}]`
}

function invalid(
  path: string,
  reason: ConstructorParameters<typeof UserDataValidationError>[1],
  detail: string,
): never {
  throw new UserDataValidationError(path, reason, detail)
}

function normalizeArray(
  input: unknown[],
  path: string,
  ancestors: Set<object>,
  options: UserDataCodecOptions,
): JsonValue[] {
  if (Object.getPrototypeOf(input) !== Array.prototype) {
    invalid(path, 'NON_PLAIN_ARRAY', 'arrays must use Array.prototype')
  }

  const symbolKey = Object.getOwnPropertySymbols(input)[0]
  if (symbolKey !== undefined) {
    invalid(
      `${path}[${String(symbolKey)}]`,
      'SYMBOL_KEY',
      'symbol keys are not JSON properties',
    )
  }

  for (const key of Object.keys(input)) {
    if (!/^(0|[1-9]\d*)$/u.test(key) || Number(key) >= input.length) {
      invalid(
        propertyPath(path, key),
        'NON_PLAIN_ARRAY',
        'arrays cannot contain named properties',
      )
    }
  }

  const normalized: JsonValue[] = []
  for (let index = 0; index < input.length; index += 1) {
    const itemPath = `${path}[${index}]`
    if (!Object.prototype.hasOwnProperty.call(input, index)) {
      invalid(itemPath, 'SPARSE_ARRAY', 'sparse arrays are not valid JSON')
    }

    const descriptor = Object.getOwnPropertyDescriptor(input, String(index))
    if (descriptor === undefined || !('value' in descriptor)) {
      invalid(itemPath, 'ACCESSOR_PROPERTY', 'accessor properties are not allowed')
    }
    if (!descriptor.enumerable) {
      invalid(
        itemPath,
        'NON_ENUMERABLE_PROPERTY',
        'non-enumerable properties are not valid JSON',
      )
    }

    normalized.push(
      normalizeValue(descriptor.value, itemPath, ancestors, options),
    )
  }

  return normalized
}

function normalizeObject(
  input: Record<string, unknown>,
  path: string,
  ancestors: Set<object>,
  options: UserDataCodecOptions,
): JsonObject {
  if (Object.getPrototypeOf(input) !== Object.prototype) {
    invalid(path, 'NON_PLAIN_OBJECT', 'expected a plain object')
  }

  const symbolKey = Object.getOwnPropertySymbols(input)[0]
  if (symbolKey !== undefined) {
    invalid(
      `${path}[${String(symbolKey)}]`,
      'SYMBOL_KEY',
      'symbol keys are not JSON properties',
    )
  }

  if (Object.prototype.hasOwnProperty.call(input, '__proto__')) {
    invalid(
      `${path}["__proto__"]`,
      'OWN_PROTO_PROPERTY',
      'own __proto__ properties are not allowed',
    )
  }

  const normalized: JsonObject = {}
  for (const key of Object.getOwnPropertyNames(input)) {
    const itemPath = propertyPath(path, key)
    const descriptor = Object.getOwnPropertyDescriptor(input, key)

    if (descriptor === undefined || !('value' in descriptor)) {
      invalid(itemPath, 'ACCESSOR_PROPERTY', 'accessor properties are not allowed')
    }
    if (!descriptor.enumerable) {
      invalid(
        itemPath,
        'NON_ENUMERABLE_PROPERTY',
        'non-enumerable properties are not valid JSON',
      )
    }

    if (key === 'gltfExtensions') {
      options.warn?.({
        code: 'GLTF_EXTENSIONS_PRESERVED',
        message:
          'gltfExtensions is loader-owned metadata and has been preserved unchanged.',
        path: itemPath,
      })
    }

    normalized[key] = normalizeValue(
      descriptor.value,
      itemPath,
      ancestors,
      options,
    )
  }

  return normalized
}

function normalizeValue(
  input: unknown,
  path: string,
  ancestors: Set<object>,
  options: UserDataCodecOptions,
): JsonValue {
  if (input === null) {
    return null
  }

  switch (typeof input) {
    case 'string':
    case 'boolean':
      return input
    case 'number':
      if (!Number.isFinite(input)) {
        invalid(path, 'NON_FINITE_NUMBER', 'numbers must be finite')
      }
      return input
    case 'bigint':
    case 'function':
    case 'symbol':
    case 'undefined':
      return invalid(
        path,
        'UNSUPPORTED_VALUE',
        `${typeof input} values are not valid JSON`,
      )
    case 'object': {
      if (ancestors.has(input)) {
        invalid(path, 'CYCLIC_REFERENCE', 'cyclic references are not valid JSON')
      }

      ancestors.add(input)
      try {
        if (Array.isArray(input)) {
          return normalizeArray(input, path, ancestors, options)
        }
        return normalizeObject(
          input as Record<string, unknown>,
          path,
          ancestors,
          options,
        )
      } finally {
        ancestors.delete(input)
      }
    }
  }

  return invalid(path, 'UNSUPPORTED_VALUE', 'unsupported runtime value')
}

function normalize<T extends JsonObject>(
  input: T,
  options?: UserDataCodecOptions,
): T
function normalize(input: unknown, options?: UserDataCodecOptions): JsonObject
function normalize(
  input: unknown,
  options: UserDataCodecOptions = {},
): JsonObject {
  if (
    input === null ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.getPrototypeOf(input) !== Object.prototype
  ) {
    invalid('$', 'NON_PLAIN_OBJECT', 'userData root must be a plain object')
  }

  return normalizeObject(
    input as Record<string, unknown>,
    '$',
    new Set<object>(),
    options,
  )
}

function clone<T extends JsonObject>(
  input: T,
  options?: UserDataCodecOptions,
): T
function clone(input: unknown, options?: UserDataCodecOptions): JsonObject
function clone(
  input: unknown,
  options: UserDataCodecOptions = {},
): JsonObject {
  return normalize(input, options)
}

function equalValues(left: JsonValue, right: JsonValue): boolean {
  if (
    left === null ||
    right === null ||
    typeof left !== 'object' ||
    typeof right !== 'object'
  ) {
    return Object.is(left, right)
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

function equals(left: unknown, right: unknown): boolean {
  return equalValues(normalize(left), normalize(right))
}

export const userDataCodec = Object.freeze({
  clone,
  equals,
  normalize,
})

export type UserDataCodec = typeof userDataCodec
