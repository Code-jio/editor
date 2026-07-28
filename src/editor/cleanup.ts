export type CleanupAction = () => void

function appendCleanupError(errors: unknown[], error: unknown): void {
  if (error instanceof AggregateError && error.errors.length > 0) {
    for (const nestedError of error.errors) {
      appendCleanupError(errors, nestedError)
    }
    return
  }

  errors.push(error)
}

export function runCleanupActions(
  actions: readonly CleanupAction[],
  aggregateMessage = 'Multiple cleanup operations failed.',
): void {
  const errors: unknown[] = []

  for (const action of actions) {
    try {
      action()
    } catch (error: unknown) {
      appendCleanupError(errors, error)
    }
  }

  if (errors.length === 1) {
    throw errors[0]
  }
  if (errors.length > 1) {
    throw new AggregateError(errors, aggregateMessage)
  }
}
