import type { EngineEvent } from '@/types/editor'

export type EngineEventListener = (event: EngineEvent) => void
export type EngineDiagnosticReporter = (error: unknown) => void

function defaultDiagnosticReporter(error: unknown): void {
  const reporter = Reflect.get(globalThis, 'reportError') as unknown
  if (typeof reporter === 'function') {
    Reflect.apply(reporter, globalThis, [error])
  }
}

export function createSafeDiagnosticReporter(
  reporter: EngineDiagnosticReporter = defaultDiagnosticReporter,
): EngineDiagnosticReporter {
  return (error) => {
    try {
      reporter(error)
    } catch {
      // Diagnostics must never affect the transaction they describe.
    }
  }
}

export class EngineEventDispatcher {
  private readonly listeners = new Set<EngineEventListener>()

  constructor(
    private readonly reportDiagnostic = createSafeDiagnosticReporter(),
  ) {}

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
      } catch (error: unknown) {
        this.reportDiagnostic(error)
        // Subscribers are observers. Their failures must not cross an
        // already-committed engine mutation or starve later subscribers.
      }
    }
  }

  clear(): void {
    this.listeners.clear()
  }
}
