import type { EngineEvent } from '@/types/editor'

export type EngineEventListener = (event: EngineEvent) => void

export class EngineEventDispatcher {
  private readonly listeners = new Set<EngineEventListener>()

  subscribe(listener: EngineEventListener): () => void {
    this.listeners.add(listener)
    let subscribed = true

    return () => {
      if (!subscribed) {
        return
      }
      subscribed = false
      this.listeners.delete(listener)
    }
  }

  emit(event: EngineEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event)
      } catch {
        // Subscribers are observers. Their failures must not cross an
        // already-committed engine mutation or starve later subscribers.
      }
    }
  }

  clear(): void {
    this.listeners.clear()
  }
}
