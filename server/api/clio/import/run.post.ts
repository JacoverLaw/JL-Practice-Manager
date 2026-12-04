import { clioImports } from '../../../db/schema'

let running = false

/** Copies contacts and matters from Clio. Safe to run again: records already copied are matched by their Clio id. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'settings')
  await mustAllowClioImport(useDb())
  if (running) throw createError({ statusCode: 409, statusMessage: 'An import is already running' })
  running = true
  try {
    const data = await readClio()
    return await useDb().transaction(async (tx) => {
      const plan = await planImport(tx, data)
      await applyImport(tx, plan, user.id)
      const { samples: _samples, ...summary } = plan.summary
      const [row] = await tx.insert(clioImports).values({ userId: user.id, summary }).returning()
      await audit(event, { action: 'clio.imported', entity: 'integration', after: { contacts: summary.contacts, matters: summary.matters, parties: summary.parties, time: summary.time, expenses: summary.expenses, invoices: summary.invoices } }, tx)
      return { at: row!.at, summary: plan.summary }
    })
  }
  finally {
    running = false
  }
})
