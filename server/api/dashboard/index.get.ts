import { z } from 'zod'
import { WIDGET_IDS, widgetsFor } from '#shared/dashboard'

const Query = z.object({ w: z.string().max(500).optional() })

/**
 * The figures for the dashboard widgets named in `w` (comma separated).
 * Widgets the signed-in role may not see are left out. Notion tasks and the
 * timers load on their own, so a slow Notion never holds up the page.
 */
export default defineEventHandler(async (event) => {
  const { user } = await requireUserSession(event)
  const { w } = await getValidatedQuery(event, Query.parse)
  const allowed = new Set<string>(widgetsFor(user.role).map(x => x.id))
  const ids = (w ? w.split(',') : WIDGET_IDS).filter((id): id is typeof WIDGET_IDS[number] => allowed.has(id))
  return { today: firmToday(), widgets: await dashboardData(useDb(), user.role, ids, firmToday()) }
})
