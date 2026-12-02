import { z } from 'zod'

/** A short-lived token for Plaid Link: to connect a bank, or with `itemId`, to sign in at the bank again. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'settings')
  const { itemId } = await readValidatedBody(event, z.object({ itemId: z.string().uuid().optional() }).parse)
  const db = useDb()
  const { api } = await savedPlaidApi(db)
  try {
    return { linkToken: await linkToken(db, api, user.id, itemId) }
  }
  catch (e) {
    throw asHttp(e)
  }
})
