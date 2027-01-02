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

/** Dollars for a chart's axis: 0 → "$0", 750000 → "$7.5K", 120000000 → "$1.2M". */
export function dollarsShort(cents: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1, minimumFractionDigits: 0 }).format(cents / 100)
}

/** A chart scale from zero to a round amount at or above `maxCents`, in at most five even steps. */
export function moneyScale(maxCents: number): { top: number, ticks: number[] } {
  const max = Math.max(maxCents, 100)
  const unit = 10 ** Math.floor(Math.log10(max / 5))
  const step = [1, 2, 2.5, 5, 10].map(n => n * unit).find(s => s * 5 >= max)!
  const count = Math.ceil(max / step)
  return { top: step * count, ticks: Array.from({ length: count + 1 }, (_, i) => i * step) }
}
