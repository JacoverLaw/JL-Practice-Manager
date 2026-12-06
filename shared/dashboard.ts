import { z } from 'zod'
import { canAccess, type Area, type Role } from './roles'

/**
 * The widgets the dashboard can show. Each belongs to an area of the app, so a
 * role only ever sees (and can only add) the widgets for areas it may open.
 * The order here is the default order on the page.
 */
export const WIDGETS = [
  { id: 'numbers', title: 'Key numbers', group: 'Practice', area: 'reports', size: 3, shown: true },
  { id: 'timers', title: 'Timers', group: 'Practice', area: 'practice', size: 1, shown: true },
  { id: 'unbilled', title: 'Ready to bill', group: 'Practice', area: 'billing', size: 1, shown: true },
  { id: 'capture', title: 'Captured time to review', group: 'Practice', area: 'practice', size: 1, shown: true },
  { id: 'invoices', title: 'Invoices due and overdue', group: 'Practice', area: 'billing', size: 2, shown: true },
  { id: 'aging', title: 'Who owes you', group: 'Practice', area: 'reports', size: 1, shown: true },
  { id: 'pl', title: 'Profit and loss', group: 'Money', area: 'accounting', size: 2, shown: true },
  { id: 'cash', title: 'Cash', group: 'Money', area: 'accounting', size: 1, shown: true },
  { id: 'bank', title: 'Bank lines to review', group: 'Money', area: 'accounting', size: 1, shown: true },
  { id: 'bills', title: 'Bills to pay', group: 'Money', area: 'accounting', size: 1, shown: true },
  { id: 'trust', title: 'Trust', group: 'Money', area: 'trust', size: 1, shown: true },
  { id: 'tasks', title: 'Notion tasks due soon', group: 'Practice', area: 'practice', size: 2, shown: true },
  { id: 'hours', title: 'Hours this week', group: 'Practice', area: 'practice', size: 1, shown: true },
  { id: 'matters', title: 'Recent matters', group: 'Practice', area: 'practice', size: 1, shown: false }
] as const satisfies readonly { id: string, title: string, group: 'Practice' | 'Money', area: Area, size: 1 | 2 | 3, shown: boolean }[]

export type WidgetId = typeof WIDGETS[number]['id']
export const WIDGET_IDS = WIDGETS.map(w => w.id) as [WidgetId, ...WidgetId[]]

export const DashboardLayout = z.object({
  widgets: z.array(z.object({
    id: z.enum(WIDGET_IDS),
    size: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    shown: z.boolean()
  })).max(50)
})
export type DashboardLayout = z.infer<typeof DashboardLayout>
export type LayoutWidget = DashboardLayout['widgets'][number]

/** The widgets a role may see. */
export const widgetsFor = (role: Role) => WIDGETS.filter(w => canAccess(role, w.area))

export function defaultLayout(role: Role): DashboardLayout {
  return { widgets: widgetsFor(role).map(w => ({ id: w.id, size: w.size, shown: w.shown })) }
}

/**
 * A saved layout made usable for a role: widgets the role may not see, or
 * listed twice, are dropped, and widgets added to the app since it was saved
 * are put at the end, hidden, so the person chooses whether to show them.
 */
export function normalizeLayout(saved: DashboardLayout | null | undefined, role: Role): DashboardLayout {
  if (!saved) return defaultLayout(role)
  const allowed = new Set<string>(widgetsFor(role).map(w => w.id))
  const seen = new Set<string>()
  const widgets: LayoutWidget[] = []
  for (const w of saved.widgets) {
    if (!allowed.has(w.id) || seen.has(w.id)) continue
    seen.add(w.id)
    widgets.push(w)
  }
  for (const w of widgetsFor(role)) {
    if (!seen.has(w.id)) widgets.push({ id: w.id, size: w.size, shown: false })
  }
  return { widgets }
}

/** Monday of the week holding `day` (YYYY-MM-DD). */
export function weekStart(day: string): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return d.toISOString().slice(0, 10)
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** The first day of the month `back` months before the one holding `day`. */
export function monthStart(day: string, back = 0): string {
  const d = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1 - back, 1))
  return d.toISOString().slice(0, 10)
}
