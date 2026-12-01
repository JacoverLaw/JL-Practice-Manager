import { z } from 'zod'
import { sql } from 'drizzle-orm'
import { tags } from '../../db/schema'
import { TAG_COLORS } from '#shared/practice'

const Body = z.object({
  name: z.string().trim().min(1).max(60),
  color: z.enum(TAG_COLORS).default('neutral')
})

/** Creates a tag, or returns the existing one when the name is already taken (ignoring case). */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const input = await readValidatedBody(event, Body.parse)
  const db = useDb()

  const [existing] = await db.select().from(tags).where(sql`lower(${tags.name}) = lower(${input.name})`).limit(1)
  if (existing) return existing

  return await db.transaction(async (tx) => {
    const [row] = await tx.insert(tags).values(input).returning()
    await audit(event, { action: 'tag.created', entity: 'tag', entityId: row!.id, after: row }, tx)
    return row!
  })
})
