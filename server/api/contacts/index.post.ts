import { contacts } from '../../db/schema'
import { ContactInput, contactDisplayName } from '#shared/practice'

export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const input = await readValidatedBody(event, ContactInput.parse)
  const db = useDb()
  if (input.companyId) await assertContactsExist(db, [input.companyId])

  return await db.transaction(async (tx) => {
    const [row] = await tx.insert(contacts).values({ ...input, displayName: contactDisplayName(input) }).returning()
    await audit(event, { action: 'contact.created', entity: 'contact', entityId: row!.id, after: row }, tx)
    return row!
  })
})
