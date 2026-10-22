// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'

import { handleHistoryShortcut } from '@/editor/historyShortcuts'

describe('history keyboard shortcuts', () => {
  it.each([
    ['z', true, false, false, 'undo'],
    ['z', false, true, false, 'undo'],
    ['y', true, false, false, 'redo'],
    ['z', true, false, true, 'redo'],
    ['Z', false, true, true, 'redo'],
  ])('routes %s with modifiers', (key, ctrlKey, metaKey, shiftKey, action) => {
    const undo = vi.fn()
    const redo = vi.fn()
    const event = new KeyboardEvent('keydown', { key: String(key), ctrlKey: Boolean(ctrlKey), metaKey: Boolean(metaKey), shiftKey: Boolean(shiftKey), cancelable: true })
    handleHistoryShortcut(event, { canUndo: true, canRedo: true }, { undo, redo })
    expect(action === 'undo' ? undo : redo).toHaveBeenCalledOnce()
    expect(event.defaultPrevented).toBe(true)
  })

  it.each(['input', 'textarea', '[contenteditable]', 'button', '[role="dialog"]'])('leaves native typing and dialog history alone in %s', (kind) => {
    const target = document.createElement(kind.startsWith('[') ? 'div' : kind)
    if (kind === '[contenteditable]') target.setAttribute('contenteditable', 'true')
    if (kind === '[role="dialog"]') target.setAttribute('role', 'dialog')
    const child = document.createElement('span')
    target.append(child)
    const undo = vi.fn()
    const event = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })
    target.addEventListener('keydown', (received) => handleHistoryShortcut(received, { canUndo: true, canRedo: true }, { undo, redo: vi.fn() }))
    child.dispatchEvent(event)
    expect(undo).toHaveBeenCalledTimes(kind === 'button' ? 1 : 0)
    expect(event.defaultPrevented).toBe(kind === 'button')
  })

  it('ignores unavailable, unrelated, composing, or already handled keys', () => {
    const undo = vi.fn()
    for (const init of [{ key: 'x', ctrlKey: true }, { key: 'z' }, { key: 'z', ctrlKey: true, altKey: true }, { key: 'z', ctrlKey: true, isComposing: true }]) {
      handleHistoryShortcut(new KeyboardEvent('keydown', init), { canUndo: true, canRedo: true }, { undo, redo: vi.fn() })
    }
    const disabled = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, cancelable: true })
    handleHistoryShortcut(disabled, { canUndo: false, canRedo: false }, { undo, redo: vi.fn() })
    expect(disabled.defaultPrevented).toBe(false)
    expect(undo).not.toHaveBeenCalled()
  })
})
