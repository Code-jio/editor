import type { HistoryState } from '@/types/editor'

export function handleHistoryShortcut(
  event: KeyboardEvent,
  availability: HistoryState,
  actions: { undo(): void; redo(): void },
): void {
  if (event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return
  // The event path protects native text history, including shadow DOM editors.
  if (event.composedPath().some((target) => target instanceof Element
    && target.closest('input, textarea, [contenteditable]:not([contenteditable="false"]), [role="dialog"]') !== null)) return
  const key = event.key.toLowerCase()
  const direction = key === 'z' ? (event.shiftKey ? 'redo' : 'undo')
    : key === 'y' && !event.shiftKey ? 'redo' : null
  if (direction === null || !availability[direction === 'undo' ? 'canUndo' : 'canRedo']) return
  event.preventDefault()
  actions[direction]()
}
