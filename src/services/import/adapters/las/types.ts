import type { JsonObject } from '@/types/json'

export interface LasAttribute {
  array: Float32Array | Uint8Array | Uint16Array
  itemSize: number
  normalized?: boolean
}

export interface LasPointData {
  attributes: Record<string, LasAttribute>
  origin: [number, number, number]
  userData: JsonObject
  warnings: { code: string; message: string }[]
}

export interface LasDecoder {
  HEAPU8: Uint8Array
  _malloc(size: number): number
  _free(pointer: number): void
  LASZip: new () => {
    open(pointer: number, size: number): void
    getPoint(pointer: number): void
    getCount(): number
    getPointLength(): number
    getPointFormat(): number
    delete(): void
  }
}

export type LasWorkerMessage =
  | { type: 'progress'; value: number }
  | { type: 'result'; result: LasPointData }
  | { type: 'error'; message: string }
