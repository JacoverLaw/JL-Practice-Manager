import { z } from 'zod'
import { NotionCreate } from '#shared/notion'

const Params = z.object({ id: z.string().uuid() })

/**
 * Adds this matter's Client Hub page and task tag to Notion, where they are
 * missing, and ties the matter to them. Runs only when someone presses the
 * button. Apart from the page's Active / Inactive mark, nothing already in Notion is changed.
 */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const body = await readValidatedBody(event, NotionCreate.parse)
  const done = await createMatterNotion(useDb(), { ...body, matterId: id })
  await audit(event, {
    action: 'matter.notion_created', entity: 'matter', entityId: id,
    before: done.before, after: { ...done.after, pageCreated: done.made.page, tagCreated: done.made.tag, tasksViewAdded: done.made.tasksView }
  })
  return { ok: true, ...done.made, name: done.plan.name, tag: done.after.notionTag ?? done.plan.name }
})
