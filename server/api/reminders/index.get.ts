/** Unpaid invoices grouped by client, for choosing who to remind. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const clients = await outstandingByClient(useDb())
  return {
    clients,
    totals: {
      invoices: clients.reduce((n, c) => n + c.invoices.length, 0),
      balanceCents: clients.reduce((n, c) => n + c.balanceCents, 0)
    }
  }
})
