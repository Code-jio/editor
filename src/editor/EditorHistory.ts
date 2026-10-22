import type { ObjectTransformSnapshot } from '@/editor/TransformController'
import type { HistoryState, ModelId, ObjectUuid } from '@/types/editor'
import type { JsonObject } from '@/types/json'

export type HistoryDirection = 'undo' | 'redo'

interface HistoryTarget {
  readonly modelId: ModelId
  readonly uuid: ObjectUuid
  readonly beforeRevision: number
  readonly afterRevision: number
}

export type EditorHistoryEntry = HistoryTarget & (
  | { readonly kind: 'user-data'; readonly before: JsonObject; readonly after: JsonObject }
  | { readonly kind: 'transform'; readonly before: ObjectTransformSnapshot; readonly after: ObjectTransformSnapshot }
  | { readonly kind: 'model-version'; readonly beforeVersion: string; readonly afterVersion: string }
)

/** Values and IDs only: no Object3D, resource, or command closure retention. */
export class EditorHistory {
  private entries: EditorHistoryEntry[] = []
  private cursor = 0

  constructor(private readonly limit = 100, private readonly onDiscard: (entry: EditorHistoryEntry) => void = () => {}) {}

  getState(): HistoryState {
    return { canUndo: this.cursor > 0, canRedo: this.cursor < this.entries.length }
  }

  peek(direction: HistoryDirection): EditorHistoryEntry | undefined {
    return this.entries[direction === 'undo' ? this.cursor - 1 : this.cursor]
  }

  push(entry: EditorHistoryEntry): void {
    this.discardRedo()
    this.entries.push(entry)
    if (this.entries.length > this.limit) this.onDiscard(this.entries.shift()!)
    this.cursor = this.entries.length
  }

  complete(direction: HistoryDirection): void {
    if (this.peek(direction) !== undefined) {
      this.cursor += direction === 'undo' ? -1 : 1
    }
  }

  discardRedo(): void {
    for (const entry of this.entries.splice(this.cursor)) this.onDiscard(entry)
  }

  removeModel(modelId: ModelId): void {
    const removed = this.entries.filter((entry) => entry.modelId === modelId)
    const applied = this.entries.slice(0, this.cursor)
      .filter((entry) => entry.modelId !== modelId)
    const pending = this.entries.slice(this.cursor)
      .filter((entry) => entry.modelId !== modelId)
    this.entries = [...applied, ...pending]
    this.cursor = applied.length
    for (const entry of removed) this.onDiscard(entry)
  }

  clear(): void {
    const removed = this.entries
    this.entries = []
    this.cursor = 0
    for (const entry of removed) this.onDiscard(entry)
  }
}
