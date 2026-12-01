import { formatClock } from '#shared/time'

export interface Timer {
  id: string
  matterId: string | null
  matterNumber: string | null
  matterTitle: string | null
  description: string
  accumulatedSeconds: number
  startedAt: string | null
}

/**
 * The signed-in user's timers, shared by every screen. The server holds the
 * truth (so a timer keeps running with the browser closed); this keeps a copy
 * and a once-a-second tick for the clocks.
 */
export function useTimers() {
  const timers = useState<Timer[]>('timers', () => [])
  const loaded = useState('timers-loaded', () => false)
  /** Server clock minus browser clock, in ms. */
  const skew = useState('timers-skew', () => 0)
  const tick = useState('timers-tick', () => Date.now())

  async function load() {
    const res = await $fetch<{ rows: Timer[], now: string }>('/api/timers')
    timers.value = res.rows
    skew.value = new Date(res.now).getTime() - Date.now()
    tick.value = Date.now()
    loaded.value = true
  }

  function seconds(t: Timer): number {
    const running = t.startedAt ? Math.max(0, Math.floor((tick.value + skew.value - new Date(t.startedAt).getTime()) / 1000)) : 0
    return t.accumulatedSeconds + running
  }
  const clock = (t: Timer) => formatClock(seconds(t))
  const running = computed(() => timers.value.find(t => t.startedAt) ?? null)

  async function create(body: { matterId?: string | null, description?: string } = {}) {
    const row = await $fetch<{ id: string }>('/api/timers', { method: 'POST', body })
    await load()
    return row.id
  }
  async function update(id: string, body: { action?: 'start' | 'pause', matterId?: string | null, description?: string }) {
    await $fetch(`/api/timers/${id}`, { method: 'PATCH', body })
    await load()
  }
  async function discard(id: string) {
    await $fetch(`/api/timers/${id}`, { method: 'DELETE' })
    await load()
  }
  async function log(id: string, body: { matterId: string, workedOn: string, description: string, billable: boolean, minutes?: number }) {
    await $fetch(`/api/timers/${id}/log`, { method: 'POST', body })
    await load()
  }

  return { timers, loaded, running, tick, load, seconds, clock, create, update, discard, log }
}

/** Matters for pickers, labelled "2026-0001 · Title". */
export function useMatterOptions() {
  const options = useState<{ id: string, label: string, clientName: string }[]>('matter-options', () => [])
  async function load() {
    const res = await $fetch<{ rows: { id: string, number: string, title: string, clientName: string }[] }>('/api/matters', { query: { scope: 'all', limit: 2000 } })
    options.value = res.rows.map(m => ({ id: m.id, label: `${m.number} · ${m.title}`, clientName: m.clientName }))
  }
  return { options, load }
}

/** Today's date in the browser's own time zone, as YYYY-MM-DD. */
export function today(): string {
  return new Date().toLocaleDateString('en-CA')
}
