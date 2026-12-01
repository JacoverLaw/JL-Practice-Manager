import { desc } from 'drizzle-orm'
import { clioImports } from '../../../db/schema'

/** The most recent import, for the settings screen. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const [last] = await useDb().select().from(clioImports).orderBy(desc(clioImports.at)).limit(1)
  return { last: last ? { at: last.at, summary: last.summary as Omit<ImportSummary, 'samples'> } : null }
})
