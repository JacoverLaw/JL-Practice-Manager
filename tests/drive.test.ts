/** Google Drive folders: proposing ties, and reading the folder tree through a stand-in API. */
import { describe, it, expect } from 'vitest'
import { DriveLinksSave, driveFolderName, driveFolderUrl, guessRoot, suggestDriveLinks, type DriveClient, type DriveFolder, type DriveMatter } from '../shared/drive'
import { clearDriveCache, driveTree, foldersIn, topFolders } from '../server/utils/drive'
import type { GoogleApi } from '../server/utils/google'

const folder = (id: string, name: string, parentId: string | null = 'root', description: string | null = null): DriveFolder => ({ id, name, description, parentId, url: driveFolderUrl(id) })
const client = (id: string, name: string, driveFolderId: string | null = null): DriveClient => ({ id, name, driveFolderId })
const matter = (id: string, clientId: string, clientName: string, title: string, over: Partial<DriveMatter> = {}): DriveMatter =>
  ({ id, number: id, title, clientId, clientName, notionName: null, closed: false, driveFolderId: null, ...over })

describe('proposing folders', () => {
  // As Clio left them: client folders under "Clio", matter folders named CLIENT-Matter, the first names in the description.
  const clientFolders = [
    folder('cf1', 'DRW Labs (fmr Ergonia)', 'clio', 'Ergonia Holdings'),
    folder('cf2', 'Purely Pizza Co', 'clio', 'Veggie Vita'),
    folder('cf3', 'Sigma Chi Foundation', 'clio', 'Sigma Chi Foundation'),
    folder('cf4', 'Halcyon Robotics', 'clio'),
    folder('cf5', 'Twin', 'clio'),
    folder('cf6', 'Twin', 'clio')
  ]
  const matterFolders = [
    folder('mf1', 'DRW LABS (FMR ERGONIA)-General IP', 'cf1', 'ERGONIA HOLDINGS-General IP'),
    folder('mf2', 'ERGONIA HOLDINGS-Perpl Labs', 'cf1', 'ERGONIA HOLDINGS-Perpl Labs'),
    folder('mf3', 'PURELY PIZZA CO.-General IP', 'cf2', 'VEGGIE VITA-General IP'),
    folder('mf4', 'Privacy dispute', 'cf3'),
    folder('mf5', 'SIGMA CHI FOUNDATION-Trademarks', 'cf3')
  ]

  it('matches clients on the folder name, then on the name Clio gave it, then without endings', () => {
    const out = suggestDriveLinks([
      client('a', 'DRW Labs (fmr Ergonia)'),
      client('b', 'Veggie Vita'),
      client('c', 'Halcyon Robotics, Inc.')
    ], [], clientFolders, matterFolders)
    expect(out).toEqual([
      { kind: 'client', id: 'a', folderId: 'cf1', reason: 'Same name' },
      { kind: 'client', id: 'b', folderId: 'cf2', reason: 'Same name as Clio gave it' },
      { kind: 'client', id: 'c', folderId: 'cf4', reason: 'Same name, endings aside' }
    ])
  })

  it('looks for a matter folder only inside its client folder', () => {
    const out = suggestDriveLinks([client('a', 'DRW Labs (fmr Ergonia)'), client('d', 'Sigma Chi Foundation')], [
      matter('1', 'a', 'DRW Labs (fmr Ergonia)', 'General IP'),
      matter('2', 'a', 'DRW Labs (fmr Ergonia)', 'Perpl Labs'),
      matter('3', 'd', 'Sigma Chi Foundation', 'Trademarks'),
      // A General IP folder exists, but under another client.
      matter('4', 'd', 'Sigma Chi Foundation', 'General IP')
    ], clientFolders, matterFolders)
    expect(out.filter(s => s.kind === 'matter')).toEqual([
      { kind: 'matter', id: '1', folderId: 'mf1', reason: 'Same client and matter name' },
      { kind: 'matter', id: '2', folderId: 'mf2', reason: 'Same matter name' },
      { kind: 'matter', id: '3', folderId: 'mf5', reason: 'Same client and matter name' }
    ])
  })

  it('uses a client\'s saved folder, and the Notion name as a last try', () => {
    const out = suggestDriveLinks([client('d', 'Sigma Chi', 'cf3')], [
      matter('1', 'd', 'Sigma Chi', 'Data privacy', { notionName: 'Privacy dispute' })
    ], clientFolders, matterFolders)
    expect(out).toEqual([{ kind: 'matter', id: '1', folderId: 'mf4', reason: 'Same as the Notion name' }])
  })

  it('never offers a folder that is taken, twice, or that two folders share a name for', () => {
    const out = suggestDriveLinks([
      client('a', 'Halcyon Robotics'),
      client('b', 'Halcyon Robotics LLC'),
      client('c', 'Twin'),
      client('d', 'Owner', 'cf1'),
      client('e', 'DRW Labs (fmr Ergonia)')
    ], [], clientFolders, matterFolders)
    expect(out).toEqual([{ kind: 'client', id: 'a', folderId: 'cf4', reason: 'Same name' }])
  })

  it('leaves alone what is already tied', () => {
    const out = suggestDriveLinks([client('a', 'DRW Labs (fmr Ergonia)', 'cf1')], [
      matter('1', 'a', 'DRW Labs (fmr Ergonia)', 'General IP', { driveFolderId: 'elsewhere' })
    ], clientFolders, matterFolders)
    expect(out).toEqual([])
  })

  it('matches a person on "Last, First", as Clio names their folders', () => {
    const folders = [folder('p1', 'McCluskey, Kari', 'clio', 'McCluskey, Kari')]
    const inner = [folder('pm1', 'MCCLUSKEY, KARI-General IP', 'p1')]
    const name = driveFolderName({ type: 'person', firstName: 'Kari', lastName: 'McCluskey', displayName: 'Kari McCluskey' })
    expect(name).toBe('McCluskey, Kari')
    const out = suggestDriveLinks([{ id: 'k', name: 'Kari McCluskey', folderName: name, driveFolderId: null }], [
      matter('1', 'k', 'Kari McCluskey', 'General IP')
    ], folders, inner)
    expect(out).toEqual([
      { kind: 'client', id: 'k', folderId: 'p1', reason: 'Same name' },
      { kind: 'matter', id: '1', folderId: 'pm1', reason: 'Same client and matter name' }
    ])
  })

  it('names folders "Last, First" only for a person with both names', () => {
    expect(driveFolderName({ type: 'company', firstName: null, lastName: null, displayName: 'Halcyon Robotics, Inc.' })).toBe('Halcyon Robotics, Inc.')
    expect(driveFolderName({ type: 'person', firstName: 'Cher', lastName: null, displayName: 'Cher' })).toBe('Cher')
  })

  it('guesses the folder holding the client folders', () => {
    expect(guessRoot([folder('1', 'Personal'), folder('2', 'Clio')])?.id).toBe('2')
    expect(guessRoot([folder('1', 'Clients'), folder('2', 'Old clients')])?.id).toBe('1')
    expect(guessRoot([folder('1', 'Personal')])).toBeNull()
  })

  it('checks what the matching screen saves', () => {
    const id = '2b0f6f8e-6c39-4a8e-9a4f-0d7b2a5f2f11'
    expect(DriveLinksSave.parse({ matters: [{ matterId: id, driveFolderId: '' }] }).matters[0]!.driveFolderId).toBeNull()
    expect(() => DriveLinksSave.parse({})).toThrow()
  })
})

describe('reading folders from Drive', () => {
  /** A stand-in Drive holding a small tree, answering two folders a page. */
  function standIn(tree: Record<string, { id: string, name: string, description?: string }[]>) {
    const asked: Record<string, any>[] = []
    const api: GoogleApi = async (path, query = {}) => {
      expect(path).toBe('/drive/v3/files')
      asked.push(query)
      const q = String(query.q)
      expect(q).toContain('mimeType = \'application/vnd.google-apps.folder\' and trashed = false')
      const parents = [...q.matchAll(/'((?:[^'\\]|\\.)*)' in parents/g)].map(m => m[1]!.replace(/\\(.)/g, '$1'))
      const all = parents.flatMap(p => (tree[p] ?? []).map(f => ({ ...f, parents: [p] })))
      const start = Number(query.pageToken ?? 0)
      const page = all.slice(start, start + 2)
      return { files: page, nextPageToken: start + 2 < all.length ? String(start + 2) : undefined } as any
    }
    return { api, asked }
  }

  it('reads the client folders and the matter folders inside them, across pages', async () => {
    clearDriveCache()
    const { api, asked } = standIn({
      root: [{ id: 'clio', name: 'Clio' }, { id: 'p', name: 'Personal' }],
      clio: [{ id: 'c1', name: 'Beta', description: 'Beta Inc' }, { id: 'c2', name: 'Alpha' }, { id: 'c3', name: 'O\'Brien' }],
      c1: [{ id: 'm1', name: 'BETA-General IP' }],
      c2: [{ id: 'm2', name: 'ALPHA-Opposition' }, { id: 'm3', name: 'ALPHA-General IP' }],
      c3: [{ id: 'm4', name: 'O\'BRIEN-General IP' }]
    })
    const top = await topFolders(api)
    expect(top.map(f => f.name)).toEqual(['Clio', 'Personal'])
    expect(top.every(f => f.parentId === null)).toBe(true)

    const { clientFolders, matterFolders } = await driveTree(api, 'clio')
    expect(clientFolders.map(f => f.name)).toEqual(['Alpha', 'Beta', 'O\'Brien'])
    expect(clientFolders.find(f => f.id === 'c1')).toMatchObject({ description: 'Beta Inc', parentId: 'clio', url: 'https://drive.google.com/drive/folders/c1' })
    expect(matterFolders.map(f => [f.id, f.parentId])).toEqual([['m3', 'c2'], ['m2', 'c2'], ['m1', 'c1'], ['m4', 'c3']])
    // A quote in a folder id or name never breaks the question.
    expect(asked.every(a => a.fields === 'nextPageToken, files(id, name, description, parents)')).toBe(true)

    // Asked again within a couple of minutes, Drive is not asked again.
    const before = asked.length
    await driveTree(api, 'clio')
    expect(asked.length).toBe(before)
    await driveTree(api, 'clio', true)
    expect(asked.length).toBeGreaterThan(before)
  })

  it('asks about many parents in groups', async () => {
    const tree: Record<string, { id: string, name: string }[]> = {}
    const ids = Array.from({ length: 95 }, (_, i) => `p${i}`)
    for (const id of ids) tree[id] = [{ id: `${id}-m`, name: `${id} matter` }]
    const { api, asked } = standIn(tree)
    const found = await foldersIn(api, ids)
    expect(found).toHaveLength(95)
    const firstPages = asked.filter(a => !a.pageToken)
    expect(firstPages).toHaveLength(3)
    expect(new Set(found.map(f => f.parentId)).size).toBe(95)
  })
})
