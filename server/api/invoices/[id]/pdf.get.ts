import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })
const Query = z.object({ download: z.string().optional() })

/** The invoice as a PDF, laid out by Invoice settings. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const { download } = await getValidatedQuery(event, Query.parse)
  const { pdf, filename } = await invoicePdf(id)
  setResponseHeaders(event, {
    'content-type': 'application/pdf',
    'content-disposition': `${download ? 'attachment' : 'inline'}; filename="${filename}"`,
    'cache-control': 'no-store'
  })
  return pdf
})
