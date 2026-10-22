import { describe, expect, it } from 'vitest'

import { EditorHistory, type EditorHistoryEntry } from '@/editor/EditorHistory'
import type { ModelId, ObjectUuid } from '@/types/editor'

function entry(index: number, model = 'model'): EditorHistoryEntry {
  return {
    kind: 'user-data', modelId: model as ModelId,
    uuid: 'object' as ObjectUuid, before: { value: index - 1 },
    after: { value: index }, beforeRevision: index - 1, afterRevision: index,
  }
}

describe('EditorHistory', () => {
  it('bounds retained edits, discards branches, and purges removed models', () => {
    const history = new EditorHistory()
    for (let index = 1; index <= 105; index += 1) history.push(entry(index))
    for (let index = 105; index >= 6; index -= 1) {
      expect(history.peek('undo')?.afterRevision).toBe(index)
      history.complete('undo')
    }
    expect(history.peek('undo')).toBeUndefined()
    expect(history.peek('redo')?.afterRevision).toBe(6)
    history.push(entry(106, 'other'))
    expect(history.peek('redo')).toBeUndefined()
    history.removeModel('other' as ModelId)
    expect(history.getState()).toEqual({ canUndo: false, canRedo: false })
  })

  it('purges both stacks without disturbing other models and clears snapshots', () => {
    const history = new EditorHistory()
    history.push(entry(1, 'a'))
    history.push(entry(2, 'b'))
    history.push(entry(3, 'a'))
    history.complete('undo')
    history.removeModel('a' as ModelId)
    expect(history.peek('undo')?.modelId).toBe('b')
    expect(history.peek('redo')).toBeUndefined()
    history.clear()
    expect(history.getState()).toEqual({ canUndo: false, canRedo: false })
  })
})
