import { z } from 'zod'
import { LOGO_MAX_BYTES, LOGO_TYPES } from '#shared/invoiceSettings'

const Body = z.object({
  mime: z.enum(LOGO_TYPES),
  /** The file, base64 encoded. */
  data: z.string().min(8).max(Math.ceil(LOGO_MAX_BYTES * 1.4))
})

const PNG = Buffer.from([0x89, 0x50, 0x4E, 0x47])
const JPG = Buffer.from([0xFF, 0xD8, 0xFF])

export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const body = await readValidatedBody(event, Body.parse)
  const bytes = Buffer.from(body.data, 'base64')
  if (bytes.length > LOGO_MAX_BYTES) throw createError({ statusCode: 413, statusMessage: 'That image is too large. Use one under 600 KB.' })
  const looksRight = body.mime === 'image/png' ? bytes.subarray(0, 4).equals(PNG) : bytes.subarray(0, 3).equals(JPG)
  if (!looksRight) throw createError({ statusCode: 400, statusMessage: 'That file is not a PNG or JPEG image.' })
  await putSetting(useDb(), 'invoice_logo', { mime: body.mime, data: bytes.toString('base64') })
  await audit(event, { action: 'settings.logo_saved', entity: 'settings', entityId: 'invoice_logo', after: { mime: body.mime, bytes: bytes.length } })
  return { ok: true }
})
