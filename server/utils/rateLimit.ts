const hits = new Map<string, number[]>()

/** Sliding-window limiter kept in memory. Fine for a single-process app. */
export function tooManyAttempts(key: string, max = 8, windowMs = 15 * 60_000): boolean {
  const now = Date.now()
  const recent = (hits.get(key) ?? []).filter(t => now - t < windowMs)
  recent.push(now)
  hits.set(key, recent)
  return recent.length > max
}

export function clearAttempts(key: string) {
  hits.delete(key)
}
