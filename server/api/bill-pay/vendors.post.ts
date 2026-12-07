import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { contacts } from '../../db/schema'
import { VendorAddress } from '#shared/vendorAddress'

const Body = z.object({
  contactId: z.string().uuid(),
  /** Link to a vendor already at BILL... */
  billVendorId: z.string().trim().max(80).optional(),
  /** ...or add them there. */
  create: VendorAddress.optional()
}).refine(b => !!b.billVendorId !== !!b.create, 'Choose a vendor at BILL or add one')

/** Links a contact to their vendor record at BILL, adding them there if needed. Bank details are entered at BILL, never here. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const parsed = Body.safeParse(await readBody(event))
  // Say which field is wrong, in words, rather than a bare "Validation Error".
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: parsed.error.issues[0]?.message ?? 'Check the address', data: { field: parsed.error.issues[0]?.path.at(-1) } })
  const body = parsed.data
  const db = useDb()
  const [contact] = await db.select().from(contacts).where(eq(contacts.id, body.contactId)).limit(1)
  if (!contact) throw createError({ statusCode: 404, statusMessage: 'Contact not found' })
  const { api } = await billComSession(await loadBillCom(db))
  const vendor = body.billVendorId
    ? await linkBillVendor(db, api, contact.id, body.billVendorId)
    : await createBillVendor(db, api, contact.id, body.create!)
  await audit(event, { action: 'contact.bill_vendor_linked', entity: 'contact', entityId: contact.id, before: { billVendorId: contact.billVendorId }, after: { billVendorId: vendor.id } })
  return { vendor }
})
