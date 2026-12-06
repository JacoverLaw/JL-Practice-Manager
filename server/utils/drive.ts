import { DriveSettings, driveFolderUrl, type DriveFolder } from '#shared/drive'
import { getSetting, putSetting } from './settings'
import type { GoogleApi } from './google'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * Google Drive, read through the firm's Google connection. Only folders are
 * read, and only when a screen asks; nothing in Drive is created, renamed,
 * moved or deleted. The answer is kept for a couple of minutes so moving
 * between screens does not ask Drive again.
 */

const FOLDER = 'application/vnd.google-apps.folder'

export async function loadDriveSettings(db: Db | Tx): Promise<DriveSettings> {
  const parsed = DriveSettings.safeParse(await getSetting(db, 'drive') ?? {})
  return parsed.success ? parsed.data : DriveSettings.parse({})
}

export async function saveDriveSettings(db: Db | Tx, settings: DriveSettings) {
  await putSetting(db, 'drive', settings)
  clearDriveCache()
}

const memory = new Map<string, { at: number, value: Promise<unknown> }>()
export function clearDriveCache() {
  memory.clear()
}
function remember<T>(key: string, fresh: boolean, load: () => Promise<T>): Promise<T> {
  const hit = memory.get(key)
  if (hit && !fresh && Date.now() - hit.at < 2 * 60_000) return hit.value as Promise<T>
  const value = load()
  memory.set(key, { at: Date.now(), value })
  value.catch(() => { if (memory.get(key)?.value === value) memory.delete(key) })
  return value
}

/** Drive's query language wants single quotes and backslashes escaped. */
const quoted = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, '\\\'')}'`

/**
 * The folders directly inside any of the given folders ('root' is My Drive).
 * Asked in groups, since one question can name only so many parents.
 */
export async function foldersIn(api: GoogleApi, parentIds: string[]): Promise<DriveFolder[]> {
  const out: DriveFolder[] = []
  for (let i = 0; i < parentIds.length; i += 40) {
    const group = parentIds.slice(i, i + 40)
    const q = `mimeType = '${FOLDER}' and trashed = false and (${group.map(id => `${quoted(id)} in parents`).join(' or ')})`
    let pageToken: string | undefined
    do {
      const res = await api<{ files?: any[], nextPageToken?: string }>('/drive/v3/files', {
        q,
        fields: 'nextPageToken, files(id, name, description, parents)',
        pageSize: 1000,
        orderBy: 'name',
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
        pageToken
      })
      for (const f of res.files ?? []) {
        // A folder can sit in a parent outside this group; keep the one that was asked about.
        const parents: string[] = f.parents ?? []
        out.push({
          id: String(f.id),
          name: String(f.name ?? ''),
          description: f.description ? String(f.description) : null,
          parentId: parents.find(p => group.includes(p)) ?? parents[0] ?? null,
          url: driveFolderUrl(String(f.id))
        })
      }
      pageToken = res.nextPageToken || undefined
    } while (pageToken && out.length < 20_000)
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** The folders at the top of My Drive, for choosing where the client folders live. */
export function topFolders(api: GoogleApi, fresh = false): Promise<DriveFolder[]> {
  return remember('top', fresh, async () => {
    const found = await foldersIn(api, ['root'])
    // My Drive's own id differs from 'root'; every folder found sits in it.
    return found.map(f => ({ ...f, parentId: null }))
  })
}

/** The client folders inside the chosen folder, and the matter folders inside each client folder. */
export function driveTree(api: GoogleApi, rootId: string, fresh = false): Promise<{ clientFolders: DriveFolder[], matterFolders: DriveFolder[] }> {
  return remember(`tree:${rootId}`, fresh, async () => {
    const clientFolders = await foldersIn(api, [rootId])
    const matterFolders = clientFolders.length ? await foldersIn(api, clientFolders.map(f => f.id)) : []
    return { clientFolders, matterFolders }
  })
}
