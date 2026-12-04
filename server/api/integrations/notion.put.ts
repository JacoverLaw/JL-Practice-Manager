import { NotionSave, NotionSettings } from '#shared/notion'

/**
 * Saves the Notion secret and which databases to read. A new secret is tried
 * against Notion first and only kept when Notion accepts it. The first time,
 * the Client Hub and the task list are picked by name when they are plain to see.
 */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { token, ...chosen } = await readValidatedBody(event, NotionSave.parse)
  const db = useDb()
  const before = await loadNotion(db)
  const secret = token || before.token
  if (!secret) throw createError({ statusCode: 400, statusMessage: 'Paste the secret from Notion.' })
  const api = notionApi(secret)
  const workspace = await notionWorkspace(api)
  const sources = await listSources(api)
  const settings = NotionSettings.parse({ ...before.settings, ...chosen })
  const guess = guessSources(sources)
  if (!settings.clientHubId && guess.clientHub) Object.assign(settings, { clientHubId: guess.clientHub.id })
  if (!settings.tasksId && guess.tasks) Object.assign(settings, { tasksId: guess.tasks.id })
  for (const key of ['clientHub', 'tasks'] as const) {
    const id = settings[`${key}Id`]
    if (!id) continue
    const found = sources.find(s => s.id === id)
    if (!found) throw createError({ statusCode: 400, statusMessage: 'That database is not shared with the app in Notion. Choose it again.' })
    settings[`${key}Name`] = found.name
  }
  if (settings.clientHubId && settings.clientHubId === settings.tasksId) throw createError({ statusCode: 400, statusMessage: 'The Client Hub and the task list are two different databases.' })
  await saveNotion(db, settings, token || undefined, workspace)
  // The audit entry records what changed, never the secret.
  await audit(event, { action: 'integration.saved', entity: 'integration', entityId: 'notion', before: before.settings, after: { ...settings, newSecret: !!token } })
  return { ok: true, workspace, sources, settings }
})
