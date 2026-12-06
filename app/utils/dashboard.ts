import type { InternalApi } from 'nitropack/types'

export type DashboardWidgets = InternalApi['/api/dashboard']['get']['widgets']
export type WidgetData<K extends keyof DashboardWidgets> = NonNullable<DashboardWidgets[K]>

/** Whole dollars, as the dashboard shows money: "$1,250", "−$40". */
export function dollars(cents: number | null | undefined): string {
  if (cents == null) return '—'
  const s = Math.abs(Math.round(cents / 100)).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
  return cents < 0 ? `−${s}` : s
}

/** "Dec 6" for a YYYY-MM-DD day. */
export function shortDay(day: string | null | undefined): string {
  if (!day) return ''
  return new Date(`${day.slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** Hours from minutes, one decimal: 90 → "1.5". */
export const hoursOf = (minutes: number) => (Math.round(minutes / 6) / 10).toFixed(1)
