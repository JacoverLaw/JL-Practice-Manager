import { formatClock } from '#shared/time'
import { matterLabel } from '#shared/practice'

export interface Timer {
  id: string
  matterId: string | null
  matterNumber: string | null
  matterTitle: string | null
  matterLabel: string | null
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
  /** Whether the timers menu in the top bar is open, and which timer it has open for editing. */
  const menuOpen = useState('timers-menu-open', () => false)
  const selected = useState<string | null>('timers-selected', () => null)
  /** The timer last started, paused or changed, so the top bar keeps showing it once paused. */
  const lastUsed = useState<string | null>('timers-last-used', () => {
    if (import.meta.server) return null
    try { return localStorage.getItem('jlpm-timer-last-used') }
    catch { return null }
  })
  function touch(id: string) {
    lastUsed.value = id
    try { localStorage.setItem('jlpm-timer-last-used', id) }
    catch {}
  }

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
  /** The timer the top bar shows: the running one, else the one last used, else the newest. */
  const shown = computed(() => running.value ?? timers.value.find(t => t.id === lastUsed.value) ?? timers.value.at(-1) ?? null)

  async function create(body: { matterId?: string | null, description?: string } = {}) {
    const row = await $fetch<{ id: string }>('/api/timers', { method: 'POST', body })
    touch(row.id)
    await load()
    return row.id
  }
  /** Starts a new timer (pausing any other) and opens it in the top bar to fill in. */
  async function startFor(matterId: string | null) {
    const id = await create({ matterId })
    selected.value = id
    menuOpen.value = true
    return id
  }
  async function update(id: string, body: { action?: 'start' | 'pause', matterId?: string | null, description?: string, seconds?: number }) {
    await $fetch(`/api/timers/${id}`, { method: 'PATCH', body })
    touch(id)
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

  return { timers, loaded, running, shown, tick, menuOpen, selected, load, seconds, clock, create, startFor, update, discard, log }
}

export interface MatterOption { id: string, label: string, number: string, clientId: string, clientName: string, title: string, closed: boolean }

/**
 * Matters for pickers, labelled "Client · Matter" and sorted so one client's
 * matters sit together. Typing matches the client, the title or the number.
 */
export function useMatterOptions() {
  const options = useState<MatterOption[]>('matter-options', () => [])
  async function load() {
    const res = await $fetch<{ rows: { id: string, number: string, title: string, clientId: string, clientName: string, statusClosed: boolean }[] }>('/api/matters', { query: { scope: 'all', limit: 2000 } })
    options.value = res.rows
      .map(m => ({ id: m.id, label: matterLabel(m), number: m.number, clientId: m.clientId, clientName: m.clientName, title: m.title, closed: m.statusClosed }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true }))
  }
  return { options, load }
}
/** Fields a matter picker searches. */
export const MATTER_FILTER_FIELDS = ['label', 'number']

/** Today's date in the browser's own time zone, as YYYY-MM-DD. */
export function today(): string {
  return new Date().toLocaleDateString('en-CA')
}
