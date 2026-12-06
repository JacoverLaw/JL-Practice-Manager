import { z } from 'zod'
import { looseKey, notionKey } from './notion'

/**
 * Google Drive holds one folder per client, and inside it one folder per
 * matter. Clio made that tree (a top folder named "Clio"); the app ties each
 * client and matter to its folder by Drive's id, so a rename on either side
 * never breaks the tie. For now the app only reads Drive: it never creates,
 * renames, moves or deletes anything there.
 */

/** Which Drive folder holds the client folders. */
export const DriveSettings = z.object({
  rootId: z.string().trim().max(200).nullable().default(null),
  rootName: z.string().trim().max(300).nullable().default(null)
})
export type DriveSettings = z.infer<typeof DriveSettings>

export const DriveRootSave = z.object({
  rootId: z.string().trim().min(1).max(200),
  rootName: z.string().trim().min(1).max(300)
})

const folderId = z.string().trim().max(200).nullish().transform(v => v || null)
/** Ties chosen on the matching screen. Only the app's own records change. */
export const DriveLinksSave = z.object({
  clients: z.array(z.object({ contactId: z.string().uuid(), driveFolderId: folderId })).max(2000).default([]),
  matters: z.array(z.object({ matterId: z.string().uuid(), driveFolderId: folderId })).max(2000).default([])
}).refine(v => v.clients.length + v.matters.length > 0, 'Nothing to save')
export type DriveLinksSave = z.infer<typeof DriveLinksSave>

export interface DriveFolder {
  id: string
  name: string
  /** Clio wrote the client or matter name here when it made the folder. */
  description: string | null
  parentId: string | null
  url: string
}

export interface DriveClient {
  id: string
  name: string
  /** The name its folder goes by: "Last, First" for a person, as Clio names them; the company name otherwise. */
  folderName?: string | null
  driveFolderId: string | null
}

/** A client's folder name: "Last, First" for a person, as Clio names person folders; the display name otherwise. */
export function driveFolderName(c: { type: 'person' | 'company', firstName?: string | null, lastName?: string | null, displayName: string }): string {
  const first = (c.firstName ?? '').trim()
  const last = (c.lastName ?? '').trim()
  if (c.type === 'person' && first && last) return `${last}, ${first}`
  return c.displayName.trim()
}

export interface DriveMatter {
  id: string
  number: string
  title: string
  clientId: string
  clientName: string
  notionName: string | null
  closed: boolean
  driveFolderId: string | null
}

export interface DriveSuggestion {
  kind: 'client' | 'matter'
  /** The client's or matter's id in the app. */
  id: string
  folderId: string
  /** Why this folder, in a few words. */
  reason: string
}

/** Opens a folder in Drive. */
export const driveFolderUrl = (id: string) => `https://drive.google.com/drive/folders/${encodeURIComponent(id)}`

/** Clio names matter folders "CLIENT-Matter"; these are the parts after each dash. */
function tails(s: string | null): string[] {
  if (!s) return []
  const out: string[] = []
  for (let i = s.indexOf('-'); i >= 0; i = s.indexOf('-', i + 1)) out.push(s.slice(i + 1))
  return out
}

/** Folders by a key; a key two folders share is dropped, since they cannot be told apart. */
function indexBy(folders: DriveFolder[], keysOf: (f: DriveFolder) => string[]) {
  const map = new Map<string, DriveFolder | null>()
  for (const f of folders) {
    for (const k of new Set(keysOf(f).filter(Boolean))) {
      const had = map.get(k)
      map.set(k, had === undefined || had?.id === f.id ? f : null)
    }
  }
  return map
}

/**
 * Proposes a folder for every client and matter that has none. A client
 * folder is matched on its name, then on the name Clio gave it (kept in the
 * folder's description), with and without company endings. A matter folder
 * is looked for only inside its client's folder, on "Client-Matter", on the
 * matter title, or on the matter's Notion name. A folder already tied to
 * something is never offered, and none is offered twice.
 */
export function suggestDriveLinks(clients: DriveClient[], matters: DriveMatter[], clientFolders: DriveFolder[], matterFolders: DriveFolder[]): DriveSuggestion[] {
  const out: DriveSuggestion[] = []
  const taken = new Set([...clients, ...matters].map(x => x.driveFolderId).filter(Boolean) as string[])
  const free = (f: DriveFolder | null | undefined): f is DriveFolder => !!f && !taken.has(f.id)

  const byName = indexBy(clientFolders, f => [notionKey(f.name)])
  const byClio = indexBy(clientFolders, f => [notionKey(f.description)])
  const byLoose = indexBy(clientFolders, f => [looseKey(f.name), looseKey(f.description)])
  const folderOfClient = new Map<string, string>()
  for (const c of clients) {
    if (c.driveFolderId) {
      folderOfClient.set(c.id, c.driveFolderId)
      continue
    }
    const names = [...new Set([c.folderName, c.name].filter(Boolean) as string[])]
    const tries: [DriveFolder | null | undefined, string][] = [
      ...names.map((n): [DriveFolder | null | undefined, string] => [byName.get(notionKey(n)), 'Same name']),
      ...names.map((n): [DriveFolder | null | undefined, string] => [byClio.get(notionKey(n)), 'Same name as Clio gave it']),
      ...names.map((n): [DriveFolder | null | undefined, string] => [byLoose.get(looseKey(n)), 'Same name, endings aside'])
    ]
    const hit = tries.find(([f]) => free(f))
    if (!hit) continue
    const f = hit[0]!
    taken.add(f.id)
    folderOfClient.set(c.id, f.id)
    out.push({ kind: 'client', id: c.id, folderId: f.id, reason: hit[1] })
  }

  const folderNameOf = new Map(clients.map(c => [c.id, c.folderName ?? null]))
  const inside = new Map<string, DriveFolder[]>()
  for (const f of matterFolders) if (f.parentId) inside.set(f.parentId, [...(inside.get(f.parentId) ?? []), f])
  for (const m of matters) {
    if (m.driveFolderId) continue
    const parent = folderOfClient.get(m.clientId)
    const here = parent ? inside.get(parent) ?? [] : []
    if (!here.length) continue
    const whole = indexBy(here, f => [notionKey(f.name), notionKey(f.description)])
    const part = indexBy(here, f => [...tails(f.name), ...tails(f.description), f.name].map(notionKey))
    const tries: [DriveFolder | null | undefined, string][] = [
      [whole.get(notionKey(`${m.clientName} ${m.title}`)), 'Same client and matter name'],
      [folderNameOf.get(m.clientId) ? whole.get(notionKey(`${folderNameOf.get(m.clientId)} ${m.title}`)) : null, 'Same client and matter name'],
      [part.get(notionKey(m.title)), 'Same matter name'],
      [m.notionName ? whole.get(notionKey(m.notionName)) ?? part.get(notionKey(m.notionName)) : null, 'Same as the Notion name']
    ]
    const hit = tries.find(([f]) => free(f))
    if (!hit) continue
    const f = hit[0]!
    taken.add(f.id)
    out.push({ kind: 'matter', id: m.id, folderId: f.id, reason: hit[1] })
  }
  return out
}

/** Picks the likely folder holding the client folders, for the first setup. */
export function guessRoot(folders: DriveFolder[]): DriveFolder | null {
  for (const test of [/^clio$/i, /^clients$/i, /clients/i]) {
    const hits = folders.filter(f => test.test(f.name.trim()))
    if (hits.length === 1) return hits[0]!
  }
  return null
}
