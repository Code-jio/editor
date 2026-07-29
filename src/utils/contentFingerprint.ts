const DEFAULT_HISTORY_LIMIT = 64

function hex32(value: number): string {
  return (value >>> 0).toString(16).padStart(8, '0')
}

/**
 * Produces a constant-size identity token without retaining the source text.
 *
 * This is intentionally not a security primitive. Four independently mixed
 * 32-bit lanes plus the UTF-16 length make accidental acknowledgement
 * collisions vanishingly unlikely while keeping pending-edit memory bounded.
 */
export function contentFingerprint(value: string): string {
  let first = 0x811c9dc5
  let second = 0x9e3779b9
  let third = 0x85ebca6b
  let fourth = 0xc2b2ae35

  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index)
    first = Math.imul(first ^ unit, 0x01000193)
    second = Math.imul(second ^ (unit + index), 0x85ebca6b)
    third = Math.imul(third ^ (unit + first), 0xc2b2ae35)
    fourth = Math.imul(fourth ^ (unit + second), 0x27d4eb2f)
  }

  return [
    'v1',
    hex32(value.length),
    hex32(first),
    hex32(second),
    hex32(third),
    hex32(fourth),
  ].join(':')
}

export function recordBoundedFingerprint(
  history: Map<string, number>,
  value: string,
  sequence: number,
  limit = DEFAULT_HISTORY_LIMIT,
): string {
  const fingerprint = contentFingerprint(value)

  // Re-inserting an identical value must represent the newest local edit.
  history.delete(fingerprint)
  history.set(fingerprint, sequence)

  while (history.size > limit) {
    const oldest = history.keys().next().value
    if (oldest === undefined) {
      break
    }
    history.delete(oldest)
  }

  return fingerprint
}
