import { eq, inArray, isNotNull } from 'drizzle-orm'
import { contacts, matters } from '../../db/schema'
import { DriveLinksSave } from '#shared/drive'

/** Saves which Drive folder belongs to each client and matter sent. Only the app's own records change; Drive is not touched. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const body = await readValidatedBody(event, DriveLinksSave.parse)
  const db = useDb()

  // One folder belongs to one client or one matter.
  const wanted = [...body.clients.map(c => c.driveFolderId), ...body.matters.map(m => m.driveFolderId)].filter(Boolean) as string[]
  if (new Set(wanted).size !== wanted.length) throw createError({ statusCode: 400, statusMessage: 'The same Drive folder is chosen twice. Each folder belongs to one client or one matter.' })

  return await db.transaction(async (tx) => {
    const clientIds = body.clients.map(c => c.contactId)
    const matterIds = body.matters.map(m => m.matterId)
    const clientsBefore = clientIds.length ? await tx.select({ id: contacts.id, name: contacts.displayName, driveFolderId: contacts.driveFolderId }).from(contacts).where(inArray(contacts.id, clientIds)).for('update') : []
    const mattersBefore = matterIds.length ? await tx.select({ id: matters.id, number: matters.number, driveFolderId: matters.driveFolderId }).from(matters).where(inArray(matters.id, matterIds)).for('update') : []
    if (clientsBefore.length !== new Set(clientIds).size || mattersBefore.length !== new Set(matterIds).size) {
      throw createError({ statusCode: 404, statusMessage: 'One of those clients or matters no longer exists.' })
    }
    if (wanted.length) {
      const heldC = await tx.select({ id: contacts.id, name: contacts.displayName, folder: contacts.driveFolderId }).from(contacts).where(inArray(contacts.driveFolderId, wanted))
      const heldM = await tx.select({ id: matters.id, number: matters.number, folder: matters.driveFolderId }).from(matters).where(inArray(matters.driveFolderId, wanted))
      // A folder held by a record not being saved now, unless that record is giving it up in this same save.
      const clash = heldC.find(h => !clientIds.includes(h.id)) ?? heldM.find(h => !matterIds.includes(h.id))
      if (clash) {
        throw createError({ statusCode: 400, statusMessage: 'number' in clash ? `That Drive folder already belongs to matter #${clash.number}. Clear it there first.` : `That Drive folder already belongs to ${clash.name}. Clear it there first.` })
      }
    }
    let changed = 0
    for (const c of body.clients) {
      const was = clientsBefore.find(b => b.id === c.contactId)!
      if (was.driveFolderId === c.driveFolderId) continue
      await tx.update(contacts).set({ driveFolderId: c.driveFolderId, updatedAt: new Date() }).where(eq(contacts.id, c.contactId))
      await audit(event, { action: 'contact.drive_linked', entity: 'contact', entityId: c.contactId, before: { driveFolderId: was.driveFolderId }, after: { driveFolderId: c.driveFolderId } }, tx)
      changed++
    }
    for (const m of body.matters) {
      const was = mattersBefore.find(b => b.id === m.matterId)!
      if (was.driveFolderId === m.driveFolderId) continue
      await tx.update(matters).set({ driveFolderId: m.driveFolderId, updatedAt: new Date() }).where(eq(matters.id, m.matterId))
      await audit(event, { action: 'matter.drive_linked', entity: 'matter', entityId: m.matterId, before: { driveFolderId: was.driveFolderId }, after: { driveFolderId: m.driveFolderId } }, tx)
      changed++
    }
    // Two records holding one folder would mean a clash slipped through; the transaction is undone.
    const dupes = await tx.select({ folder: contacts.driveFolderId }).from(contacts).where(isNotNull(contacts.driveFolderId))
    const dupesM = await tx.select({ folder: matters.driveFolderId }).from(matters).where(isNotNull(matters.driveFolderId))
    const all = [...dupes, ...dupesM].map(r => r.folder!)
    if (new Set(all).size !== all.length) throw createError({ statusCode: 400, statusMessage: 'A Drive folder would belong to two records. Clear it from one of them first.' })
    return { ok: true, changed }
  })
})
