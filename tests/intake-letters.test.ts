/**
 * Engagement letters from Google Docs templates, the signed copy, and the
 * retainer link. Google, Confido and Claude are stand-ins.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { driveIdFromLink, fieldsIn, letterName, letterValues, pickSigned } from '../shared/intakeLetters'
import { findSignedCopy, loadLetterSettings, makeLetter, retainerPaid, templateFromLetter } from '../server/utils/intakeLetters'
import type { GoogleApi, GoogleWrite } from '../server/utils/google'
import type { ConfidoApi } from '../server/utils/confido'
import type { IntakeReader } from '../server/utils/intakeSources'

const intake = { title: 'EMBER & OAK trademark application', marks: 'EMBER & OAK', goodsServices: 'Coffee', hourlyRateCents: 40000, flatFeeCents: 195000, retainerCents: 250000, retainerLinkUrl: 'https://pay.example/r1' }

describe('letter fields', () => {
  it('fills a company letter to its contact person', () => {
    const v = letterValues(intake,
      { type: 'company', displayName: 'Northwind Coffee Roasters LLC', firstName: null, lastName: null, email: 'office@northwind.example', address: '1 Main St\nEvanston, IL 60201' },
      { displayName: 'Dana Ruiz', firstName: 'Dana', email: 'dana@northwind.example, dana2@x.example', jobTitle: 'Owner' },
      new Date('2026-12-07T15:00:00Z'))
    expect(v.Date).toBe('December 7, 2026')
    expect(v.Client).toBe('Northwind Coffee Roasters LLC')
    expect(v.Contact).toBe('Dana Ruiz')
    expect(v.Salutation).toBe('Dana')
    expect(v.Email).toBe('dana@northwind.example')
    expect(v['Hourly rate']).toBe('$400')
    expect(v['Flat fee']).toBe('$1,950')
    expect(v.Retainer).toBe('$2,500')
    expect(v['Retainer link']).toBe('https://pay.example/r1')
    expect(v.Scope).toBe('matters relating to EMBER & OAK trademark application')
  })

  it('fills a person\'s letter to them', () => {
    const v = letterValues({ ...intake, hourlyRateCents: null, retainerCents: null, retainerLinkUrl: null },
      { type: 'person', displayName: 'Wormley, Kimberley', firstName: 'Kimberley', lastName: 'Wormley', email: 'kim@x.example', address: null }, null)
    expect(v.Client).toBe('Kimberley Wormley')
    expect(v.Contact).toBe('Wormley, Kimberley')
    expect(v.Salutation).toBe('Kimberley')
    expect(v['Hourly rate']).toBe('')
  })

  it('finds fields, names the letter, and reads Drive links', () => {
    expect(fieldsIn('Dear {{Salutation}}: {{ Client }} and {{Client}} {{Scope}}')).toEqual(['Salutation', 'Client', 'Scope'])
    expect(letterName('Acme / Co', new Date('2026-12-07T15:00:00Z'))).toBe('Acme   Co - Engagement Letter - 2026-12-07')
    expect(driveIdFromLink('https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit')).toBe('1AbCdEfGhIjKlMnOpQrStUvWxYz012345')
    expect(driveIdFromLink('https://drive.google.com/file/d/1yAsEIlGlbyi_Li9fQtthhmTM14gGVznl/view?usp=drivesdk')).toBe('1yAsEIlGlbyi_Li9fQtthhmTM14gGVznl')
    expect(driveIdFromLink('hello')).toBeNull()
  })

  it('picks the signed PDF made after the letter', () => {
    const madeAt = '2026-12-07T15:00:00Z'
    const files = [
      { id: 'old', name: 'Old - Signed.pdf', createdTime: '2026-12-01T10:00:00Z', mimeType: 'application/pdf' },
      { id: 'doc', name: 'Acme - Engagement Letter', createdTime: '2026-12-07T15:00:01Z', mimeType: 'application/vnd.google-apps.document' },
      { id: 'audit', name: 'Audit trail.pdf', createdTime: '2026-12-08T10:00:00Z', mimeType: 'application/pdf' },
      { id: 'signed', name: 'Acme - Engagement Letter - 2026-12-07 (signed).pdf', createdTime: '2026-12-08T09:59:00Z', mimeType: 'application/pdf' }
    ]
    expect(pickSigned(files, { name: 'Acme - Engagement Letter - 2026-12-07', madeAt })?.id).toBe('signed')
    expect(pickSigned(files.slice(0, 2), { name: 'x', madeAt })).toBeNull()
  })
})

describe('making the letter', () => {
  it('copies the template into the folder and fills each field', async () => {
    const calls: { path: string, init?: GoogleWrite }[] = []
    const api: GoogleApi = async (path, _q, init) => {
      calls.push({ path, init })
      return (path.endsWith('/copy') ? { id: 'newdoc', name: 'Acme - Engagement Letter' } : {}) as any
    }
    const doc = await makeLetter(api, 'tmpl123', 'folder9', 'Acme - Engagement Letter', { Client: 'Acme LLC', Date: 'December 7, 2026' })
    expect(doc.id).toBe('newdoc')
    expect(calls[0]).toMatchObject({ path: '/drive/v3/files/tmpl123/copy', init: { method: 'POST', body: { name: 'Acme - Engagement Letter', parents: ['folder9'] } } })
    expect(calls[1]!.path).toBe('/docs/v1/documents/newdoc:batchUpdate')
    expect((calls[1]!.init!.body as any).requests).toEqual([
      { replaceAllText: { containsText: { text: '{{Client}}', matchCase: true }, replaceText: 'Acme LLC' } },
      { replaceAllText: { containsText: { text: '{{Date}}', matchCase: true }, replaceText: 'December 7, 2026' } }
    ])
  })

  it('looks for the signed copy only in the prospect\'s folder', async () => {
    let q = ''
    const api: GoogleApi = async (_p, query) => {
      q = String(query?.q)
      return { files: [{ id: 's', name: 'Letter (signed).pdf', createdTime: '2026-12-09T00:00:00Z', mimeType: 'application/pdf' }] } as any
    }
    const f = await findSignedCopy(api, 'folder9', { name: 'Letter', madeAt: '2026-12-08T00:00:00Z' })
    expect(q).toBe('\'folder9\' in parents and trashed = false')
    expect(f?.id).toBe('s')
  })
})

describe('the retainer', () => {
  it('adds up good payments on the link, without card fees, dated by the first', async () => {
    const api: ConfidoApi = async () => ({
      transactionsList: { transactions: [
        { amountProcessed: 150000, surchargeAmount: 0, status_v2: 'SUCCESSFUL', createdOn: '2026-12-08T03:00:00Z' },
        { amountProcessed: 103000, surchargeAmount: 3000, status_v2: 'PENDING', createdOn: '2026-12-09T15:00:00Z' },
        { amountProcessed: 50000, surchargeAmount: 0, status_v2: 'FAILED', createdOn: '2026-12-09T16:00:00Z' }
      ] }
    }) as any
    expect(await retainerPaid(api, 'link1')).toEqual({ cents: 250000, on: '2026-12-07' })
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('a template from a past letter', () => {
  let db: ReturnType<typeof createDb>
  beforeAll(async () => {
    await runMigrations(url!)
    db = createDb(url!)
    await db.execute(sql`delete from app_settings where key = 'intake_letters'`)
  })
  afterAll(async () => {
    await db.execute(sql`delete from app_settings where key = 'intake_letters'`)
  })

  it('copies it as a Google Doc and swaps only text that is really there for fields', async () => {
    const letter = 'December 7, 2025\nWilder Things, LLC\nBill Levine\n924 Green Bay Road\nWinnetka, IL 60093\nDear Mr. Levine\nto represent Wilder Things, LLC ("Client") in connection with the management of trademarks.\nrate of $400 per hour'
    const writes: { path: string, body: any }[] = []
    const api: GoogleApi = async (path, _q, init) => {
      if (init?.text) return letter as any
      if (init?.method) {
        writes.push({ path, body: init.body })
        if (path === '/drive/v3/files') return { id: 'tfolder' } as any
        if (path.endsWith('/copy')) return { id: 'tdoc', name: init.body && (init.body as any).name } as any
        return {} as any
      }
      if (path.endsWith('/tfolder')) return { id: 'tfolder' } as any
      return { id: 'src1', name: 'Engagement Letter (Wild Thing).docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } as any
    }
    const reader: IntakeReader = {
      extract: async () => { throw new Error('no') },
      suggest: async () => { throw new Error('no') },
      templatize: async () => ({ replacements: [
        { find: 'Wilder Things', field: 'Client' },
        { find: 'Wilder Things, LLC', field: 'Client' },
        { find: 'Mr. Levine', field: 'Salutation' },
        { find: 'Winnetka, IL 60093', field: null },
        { find: 'Not in the letter', field: 'Contact' },
        { find: 'Bill\nLevine', field: 'Contact' },
        { find: '$400', field: 'Hourly rate' }
      ] })
    }
    const t = await templateFromLetter(db, api, reader, 'src1')
    expect(t.id).toBe('tdoc')
    expect(writes[0]).toMatchObject({ path: '/drive/v3/files', body: { name: 'Engagement letter templates', mimeType: 'application/vnd.google-apps.folder', parents: ['root'] } })
    expect(writes[1]).toMatchObject({ path: '/drive/v3/files/src1/copy', body: { mimeType: 'application/vnd.google-apps.document', parents: ['tfolder'], name: 'Engagement letter template (from Engagement Letter (Wild Thing))' } })
    const finds = writes[2]!.body.requests.map((r: any) => [r.replaceAllText.containsText.text, r.replaceAllText.replaceText])
    expect(finds).toEqual([
      ['Wilder Things, LLC', '{{Client}}'],
      ['Winnetka, IL 60093', ''],
      ['Wilder Things', '{{Client}}'],
      ['Mr. Levine', '{{Salutation}}'],
      ['$400', '{{Hourly rate}}']
    ])
    expect((await loadLetterSettings(db)).templatesFolderId).toBe('tfolder')
  })
})
