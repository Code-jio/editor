import { createRequire } from 'node:module'
import { describe, expect, it, vi } from 'vitest'

import { UserDataValidationError } from '@/types/errors'
import type { EditorWarning } from '@/types/editor'
import { userDataCodec } from '@/utils/userDataCodec'

interface JSDOMInstance {
  readonly window: {
    readonly document: {
      querySelector(selector: string): object | null
    }
  }
}

const runtimeRequire = createRequire(import.meta.url)
const { JSDOM } = runtimeRequire('jsdom') as {
  readonly JSDOM: new (html?: string) => JSDOMInstance
}
const { Object3D } = runtimeRequire('three') as {
  readonly Object3D: new () => object
}

describe('userDataCodec', () => {
  it('normalizes supported JSON data into an independent plain object', () => {
    const input = {
      title: 'sample',
      enabled: true,
      count: 3,
      empty: null,
      nested: {
        tags: ['a', 2, false, null, { z: 1 }],
      },
    }

    const normalized = userDataCodec.normalize(input)

    expect(normalized).toEqual(input)
    expect(normalized).not.toBe(input)
    expect(normalized.nested).not.toBe(input.nested)
    expect(normalized.nested.tags).not.toBe(input.nested.tags)

    input.nested.tags[0] = 'changed'
    expect(normalized.nested.tags[0]).toBe('a')
  })

  it('rejects non-object roots with a JSONPath error', () => {
    for (const input of [null, [], 'value', 1, true]) {
      expect(() => userDataCodec.normalize(input)).toThrowError(
        expect.objectContaining({
          name: 'UserDataValidationError',
          path: '$',
        }),
      )
    }
  })

  it.each([
    ['undefined', undefined],
    ['function', () => undefined],
    ['symbol', Symbol('invalid')],
    ['bigint', 1n],
    ['Date', new Date('2026-01-01T00:00:00.000Z')],
    ['Map', new Map([['key', 'value']])],
    ['Set', new Set(['value'])],
    ['Three.js Object3D', new Object3D()],
  ])('rejects a nested %s and reports its JSONPath', (_label, value) => {
    expect(() =>
      userDataCodec.normalize({
        safe: {
          invalid: value,
        },
      }),
    ).toThrowError(
      expect.objectContaining({
        name: 'UserDataValidationError',
        path: '$.safe.invalid',
      }),
    )
  })

  it('rejects DOM instances created by JSDOM', () => {
    const dom = new JSDOM('<main id="target"></main>')
    const target = dom.window.document.querySelector('#target')

    expect(() => userDataCodec.normalize({ target })).toThrowError(
      expect.objectContaining({
        name: 'UserDataValidationError',
        path: '$.target',
      }),
    )
  })

  it.each([
    ['NaN', Number.NaN],
    ['positive infinity', Number.POSITIVE_INFINITY],
    ['negative infinity', Number.NEGATIVE_INFINITY],
  ])('rejects %s numbers', (_label, value) => {
    expect(() => userDataCodec.normalize({ measurements: [value] })).toThrowError(
      expect.objectContaining({
        name: 'UserDataValidationError',
        path: '$.measurements[0]',
      }),
    )
  })

  it('rejects sparse arrays at the missing index', () => {
    const sparse = new Array<string>(3)
    sparse[0] = 'first'
    sparse[2] = 'third'

    expect(() => userDataCodec.normalize({ sparse })).toThrowError(
      expect.objectContaining({
        name: 'UserDataValidationError',
        path: '$.sparse[1]',
      }),
    )
  })

  it('rejects cyclic references and reports the repeated path', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic

    expect(() => userDataCodec.normalize({ cyclic })).toThrowError(
      expect.objectContaining({
        name: 'UserDataValidationError',
        path: '$.cyclic.self',
      }),
    )
  })

  it('rejects an own __proto__ property', () => {
    const parsed = JSON.parse('{"__proto__":{"polluted":true}}') as Record<
      string,
      unknown
    >

    expect(() => userDataCodec.normalize(parsed)).toThrowError(
      expect.objectContaining({
        name: 'UserDataValidationError',
        path: '$["__proto__"]',
      }),
    )
  })

  it('rejects class instances and objects with non-plain prototypes', () => {
    class CustomValue {
      value = 'invalid'
    }

    const nullPrototype = Object.assign(Object.create(null) as object, {
      value: 'invalid',
    })

    expect(() => userDataCodec.normalize({ custom: new CustomValue() })).toThrow(
      UserDataValidationError,
    )
    expect(() => userDataCodec.normalize({ nullPrototype })).toThrowError(
      expect.objectContaining({ path: '$.nullPrototype' }),
    )
  })

  it('keeps gltfExtensions while emitting a warning instead of rejecting it', () => {
    const warnings: EditorWarning[] = []
    const warn = vi.fn((warning: EditorWarning) => warnings.push(warning))
    const input = {
      gltfExtensions: {
        EXT_mesh_gpu_instancing: {
          attributes: {
            TRANSLATION: 0,
          },
        },
      },
    }

    const normalized = userDataCodec.normalize(input, { warn })

    expect(normalized).toEqual(input)
    expect(warn).toHaveBeenCalledOnce()
    expect(warnings).toEqual([
      expect.objectContaining({
        code: 'GLTF_EXTENSIONS_PRESERVED',
        path: '$.gltfExtensions',
      }),
    ])
  })

  it('clones validated userData without retaining nested references', () => {
    const source = {
      nested: {
        items: [{ value: 1 }],
      },
    }

    const clone = userDataCodec.clone(source)

    expect(clone).toEqual(source)
    expect(clone).not.toBe(source)
    expect(clone.nested).not.toBe(source.nested)
    expect(clone.nested.items).not.toBe(source.nested.items)
    expect(clone.nested.items[0]).not.toBe(source.nested.items[0])
  })

  it('compares object keys without order while preserving array order', () => {
    expect(
      userDataCodec.equals(
        { alpha: 1, nested: { beta: true, gamma: ['x', 'y'] } },
        { nested: { gamma: ['x', 'y'], beta: true }, alpha: 1 },
      ),
    ).toBe(true)

    expect(
      userDataCodec.equals(
        { alpha: 1, nested: { gamma: ['x', 'y'] } },
        { nested: { gamma: ['y', 'x'] }, alpha: 1 },
      ),
    ).toBe(false)
  })
})
