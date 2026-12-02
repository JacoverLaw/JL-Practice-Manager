import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { contacts } from '../../db/schema'

const Body = z.object({
  contactId: z.string().uuid(),
  /** Link to a vendor already at BILL... */
  billVendorId: z.string().trim().max(80).optional(),
  /** ...or add them there. */
  create: z.object({
    name: z.string().trim().min(1).max(100),
    email: z.string().trim().email().nullish().transform(v => v || null),
    line1: z.string().trim().min(1, 'Enter the street address').max(200),
    line2: z.string().trim().max(200).nullish().transform(v => v || null),
    city: z.string().trim().min(1, 'Enter the city').max(100),
    state: z.string().trim().max(100).nullish().transform(v => v || null),
    zip: z.string().trim().min(1, 'Enter the ZIP or postal code').max(20),
    country: z.string().trim().length(2, 'Use a two-letter country code, like US').transform(v => v.toUpperCase())
  }).optional()
}).refine(b => !!b.billVendorId !== !!b.create, 'Choose a vendor at BILL or add one')

/** Links a contact to their vendor record at BILL, adding them there if needed. Bank details are entered at BILL, never here. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const body = await readValidatedBody(event, Body.parse)
  const db = useDb()
  const [contact] = await db.select().from(contacts).where(eq(contacts.id, body.contactId)).limit(1)
  if (!contact) throw createError({ statusCode: 404, statusMessage: 'Contact not found' })
  if (body.create?.country === 'US' && body.create.state && !/^[A-Z]{2}$/i.test(body.create.state)) {
    throw createError({ statusCode: 400, statusMessage: 'Use the two-letter state code, like IL.' })
  }
  const { api } = await billComSession(await loadBillCom(db))
  const vendor = body.billVendorId
    ? await linkBillVendor(db, api, contact.id, body.billVendorId)
    : await createBillVendor(db, api, contact.id, { ...body.create!, state: body.create!.state?.toUpperCase() ?? null })
  await audit(event, { action: 'contact.bill_vendor_linked', entity: 'contact', entityId: contact.id, before: { billVendorId: contact.billVendorId }, after: { billVendorId: vendor.id } })
  return { vendor }
})
