import { eq, inArray } from 'drizzle-orm'
import { matters } from '../../db/schema'
import { NotionLinksSave } from '#shared/notion'

/** Saves the Notion name, page and tag for the matters sent. Only the app's own records change; Notion is not touched. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { links } = await readValidatedBody(event, NotionLinksSave.parse)
  const db = useDb()
  const ids = links.map(l => l.matterId)

  // One Client Hub page holds one matter's notes, so a page cannot be given to two.
  const wanted = links.filter(l => l.notionPageId)
  const twice = wanted.find((l, i) => wanted.findIndex(x => x.notionPageId === l.notionPageId) !== i)
  if (twice) throw createError({ statusCode: 400, statusMessage: 'The same Notion page is chosen for two matters. Each page belongs to one matter.' })

  return await db.transaction(async (tx) => {
    const before = await tx.select({ id: matters.id, number: matters.number, notionName: matters.notionName, notionPageId: matters.notionPageId, notionTag: matters.notionTag })
      .from(matters).where(inArray(matters.id, ids)).for('update')
    if (before.length !== new Set(ids).size) throw createError({ statusCode: 404, statusMessage: 'One of those matters no longer exists.' })
    if (wanted.length) {
      const held = await tx.select({ id: matters.id, number: matters.number, notionPageId: matters.notionPageId }).from(matters)
        .where(inArray(matters.notionPageId, wanted.map(l => l.notionPageId!)))
      const clash = held.find(h => !ids.includes(h.id))
      if (clash) throw createError({ statusCode: 400, statusMessage: `That Notion page already belongs to matter #${clash.number}. Clear it there first.` })
    }
    let changed = 0
    for (const l of links) {
      const was = before.find(b => b.id === l.matterId)!
      if (was.notionName === l.notionName && was.notionPageId === l.notionPageId && was.notionTag === l.notionTag) continue
      await tx.update(matters).set({ notionName: l.notionName, notionPageId: l.notionPageId, notionTag: l.notionTag, updatedAt: new Date() }).where(eq(matters.id, l.matterId))
      await audit(event, {
        action: 'matter.notion_linked', entity: 'matter', entityId: l.matterId,
        before: { notionName: was.notionName, notionPageId: was.notionPageId, notionTag: was.notionTag },
        after: { notionName: l.notionName, notionPageId: l.notionPageId, notionTag: l.notionTag }
      }, tx)
      changed++
    }
    return { ok: true, changed }
  })
})
