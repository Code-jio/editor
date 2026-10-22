import type { JsonObject } from '@/types/json'

export type CadFormat = 'step' | 'stp' | 'iges' | 'igs' | 'ifc'
export type CadColor = [number, number, number, number]

export interface CadGeometryData {
  positions: Float32Array
  normals?: Float32Array
  indices: Uint32Array
}

export interface CadMeshData {
  name: string
  geometry: number
  colors: CadColor[]
  groups?: { start: number; count: number; materialIndex: number }[]
  matrix?: number[]
  userData: JsonObject
}

export interface CadNodeData {
  name: string
  meshes: number[]
  children: CadNodeData[]
  userData: JsonObject
}

export interface CadSceneData {
  geometries: CadGeometryData[]
  meshes: CadMeshData[]
  root: CadNodeData
  warnings: { code: string; message: string }[]
}

export interface CadWorkerRequest {
  format: CadFormat
  fileName: string
  bytes: ArrayBuffer
  scriptUrl: string
  wasmUrl: string
}

export type CadWorkerMessage =
  | { type: 'progress'; value: number | null }
  | { type: 'result'; result: CadSceneData }
  | { type: 'error'; message: string }
