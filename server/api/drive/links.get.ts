import { asc, eq, inArray } from 'drizzle-orm'
import { contacts, matterStatuses, matters } from '../../db/schema'
import { driveFolderName, guessRoot, suggestDriveLinks, type DriveFolder } from '#shared/drive'

/**
 * Everything the Drive matching screen needs: the clients and matters with
 * the folder each is tied to, the folders found in Drive, and a proposal for
 * each one still missing a folder. Drive is only read.
 */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const db = useDb()
  const fresh = getQuery(event).fresh === '1'

  const matterRows = await db.select({
    id: matters.id, number: matters.number, title: matters.title, clientId: matters.clientId, clientName: contacts.displayName,
    notionName: matters.notionName, closed: matterStatuses.isClosed, driveFolderId: matters.driveFolderId
  }).from(matters).innerJoin(contacts, eq(contacts.id, matters.clientId)).innerJoin(matterStatuses, eq(matterStatuses.id, matters.statusId))
    .orderBy(asc(contacts.displayName), asc(matters.openedOn), asc(matters.number))
  const clientIds = [...new Set(matterRows.map(m => m.clientId))]
  const clientRows = (clientIds.length
    ? await db.select({ id: contacts.id, name: contacts.displayName, type: contacts.type, firstName: contacts.firstName, lastName: contacts.lastName, driveFolderId: contacts.driveFolderId }).from(contacts)
      .where(inArray(contacts.id, clientIds)).orderBy(asc(contacts.displayName))
    : []).map(({ type, firstName, lastName, ...c }) => ({ ...c, folderName: driveFolderName({ type, firstName, lastName, displayName: c.name }) }))

  const { secrets } = await loadGoogle(db)
  const settings = await loadDriveSettings(db)
  const hasDrive = googleHasDrive(secrets)
  let roots: DriveFolder[] = []
  let clientFolders: DriveFolder[] = []
  let matterFolders: DriveFolder[] = []
  let problem: string | null = null
  if (hasDrive) {
    const api = googleApi(db)
    try {
      roots = await topFolders(api, fresh)
      if (settings.rootId) ({ clientFolders, matterFolders } = await driveTree(api, settings.rootId, fresh))
    }
    catch (e: any) {
      problem = String(e?.statusMessage || 'Google Drive could not be read')
    }
  }
  return {
    google: { connected: !!secrets?.refreshToken, hasDrive },
    root: settings.rootId ? { id: settings.rootId, name: settings.rootName } : null,
    roots,
    guessedRootId: guessRoot(roots)?.id ?? null,
    problem,
    clients: clientRows,
    matters: matterRows,
    clientFolders,
    matterFolders,
    suggestions: settings.rootId ? suggestDriveLinks(clientRows, matterRows, clientFolders, matterFolders) : []
  }
})
