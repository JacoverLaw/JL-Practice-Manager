import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { expenseFiles } from '../../db/schema'

const Params = z.object({ id: z.string().uuid() })

/** Opens a kept receipt or invoice in the browser. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const [file] = await useDb().select().from(expenseFiles).where(eq(expenseFiles.id, id)).limit(1)
  if (!file) throw createError({ statusCode: 404, statusMessage: 'File not found' })
  setResponseHeaders(event, {
    'content-type': file.contentType,
    'content-disposition': `${getQuery(event).download ? 'attachment' : 'inline'}; filename="${file.fileName}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': 'sandbox'
  })
  return file.data
})
