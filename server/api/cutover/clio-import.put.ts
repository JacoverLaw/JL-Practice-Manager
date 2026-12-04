import { z } from 'zod'

const Body = z.object({ off: z.boolean() })

/** Switches the copy from Clio off, or back on. Only the owner may. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'settings')
  if (user.role !== 'owner') throw createError({ statusCode: 403, statusMessage: 'Only the owner can switch the Clio copy off or on.' })
  const { off } = await readValidatedBody(event, Body.parse)
  return await useDb().transaction(async (tx) => {
    const before = await clioImportOff(tx)
    await setClioImportOff(tx, off)
    if (before !== off) await audit(event, { action: off ? 'cutover.clio_import_off' : 'cutover.clio_import_on', entity: 'integration', before: { off: before }, after: { off } }, tx)
    return { off }
  })
})
