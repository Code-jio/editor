/** Bounds parsers whose upstream worker promises do not reject on termination. */
export class GltfCancellation {
  readonly controller = new AbortController()
  readonly signal = this.controller.signal
  private readonly aborted: Promise<never>
  private readonly abortActions = new Set<() => void>()
  private readonly timer: ReturnType<typeof setTimeout>
  private readonly forwardAbort: () => void

  constructor(private readonly source: AbortSignal | undefined, timeoutMs = 60_000) {
    this.aborted = new Promise<never>((_resolve, reject) => {
      this.signal.addEventListener('abort', () => {
        const failures: unknown[] = []
        for (const action of this.abortActions) {
          try { action() } catch (error) { failures.push(error) }
        }
        reject(failures.length === 0 ? this.signal.reason : new AggregateError(
          [this.signal.reason, ...failures], 'glTF cancellation cleanup failed.',
        ))
      }, { once: true })
    })
    // The first race may not be installed yet if the input was already aborted.
    void this.aborted.catch(() => undefined)
    this.forwardAbort = () => this.cancel(source?.reason)
    source?.addEventListener('abort', this.forwardAbort, { once: true })
    this.timer = setTimeout(() => this.cancel(new Error(`glTF parsing timed out after ${timeoutMs} ms.`)), timeoutMs)
    if (source?.aborted) this.forwardAbort()
  }

  cancel(reason: unknown = new DOMException('The import was cancelled.', 'AbortError')): void {
    if (!this.signal.aborted) this.controller.abort(reason)
  }

  onAbort(action: () => void): void {
    this.abortActions.add(action)
    if (this.signal.aborted) action()
  }

  async run<T>(task: Promise<T>, disposeLateResult?: (value: T) => void): Promise<T> {
    const guarded = task.then((value) => {
      if (this.signal.aborted) {
        disposeLateResult?.(value)
        throw this.signal.reason
      }
      return value
    })
    return Promise.race([guarded, this.aborted])
  }

  dispose(): void {
    clearTimeout(this.timer)
    this.source?.removeEventListener('abort', this.forwardAbort)
    this.abortActions.clear()
  }
}
