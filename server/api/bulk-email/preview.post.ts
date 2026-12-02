import { BulkEmailInput } from '#shared/invoiceSettings'

/** Shows who would get what, before a bulk send. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'billing')
  const body = await readValidatedBody(event, BulkEmailInput.parse)
  const email = await loadEmailSettings(useDb())
  return { ready: emailReady(email), from: email.fromAddress, rows: await planBulkEmail(body.invoiceIds, body.kind, body.templateId, body.today, user.id) }
})
