/** Matters with work ready to bill. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const rows = await unbilledByMatter(useDb())
  return { rows, totalCents: rows.reduce((n, r) => n + r.totalCents, 0) }
})
