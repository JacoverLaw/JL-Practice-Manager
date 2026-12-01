import { CombinedReminderInput } from '#shared/invoiceSettings'

/** Shows the one message each client would get, before sending. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const body = await readValidatedBody(event, CombinedReminderInput.parse)
  const email = await loadEmailSettings(useDb())
  const { plans } = await planCombinedReminders(body.invoiceIds, body.templateId, body.today)
  return { ready: emailReady(email), from: email.fromAddress, plans }
})
