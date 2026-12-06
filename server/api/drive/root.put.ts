import { DriveRootSave } from '#shared/drive'

/** Chooses the Drive folder that holds the client folders. Drive itself is not touched. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const body = await readValidatedBody(event, DriveRootSave.parse)
  const db = useDb()
  const before = await loadDriveSettings(db)
  await saveDriveSettings(db, { rootId: body.rootId, rootName: body.rootName })
  await audit(event, { action: 'integration.drive_root', entity: 'integration', entityId: 'drive', before, after: body })
  return { ok: true }
})
