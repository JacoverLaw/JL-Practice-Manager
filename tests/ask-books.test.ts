/**
 * "Ask your books": the read-only logins Claude's queries run as, and the
 * question loop with a stand-in for Claude. Against a real Postgres database
 * (TEST_DATABASE_URL).
 */
import { randomBytes } from 'node:crypto'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { sql } from 'drizzle-orm'
import type Anthropic from '@anthropic-ai/sdk'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { contacts, matterStatuses, matters, timeEntries, users } from '../server/db/schema'
import { ASK_VIEWS, askReader, closeAskReaders, describeViews, runAskQuery, setupAskSchema, viewsFor } from '../server/utils/askViews'
import { askBooks, askSystemPrompt, type AskModel } from '../server/utils/askBooks'
import { postEntry } from '../server/utils/ledger'

describe('what Claude is told', () => {
  it('shows the accountant only the money views', () => {
    const names = viewsFor('accountant').map(v => v.name)
    expect(names).toContain('ledger_lines')
    expect(names).toContain('invoices')
    expect(names).not.toContain('time_entries')
    expect(names).not.toContain('trust_transactions')
    expect(describeViews('accountant')).not.toMatch(/time_entries/)
    expect(askSystemPrompt('owner')).toMatch(/ask\.time_entries/)
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

function message(content: unknown[], stop: string): Anthropic.Beta.BetaMessage {
  return { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, stop_details: null, usage: {} } as unknown as Anthropic.Beta.BetaMessage
}

suite('ask your books', () => {
  let db: ReturnType<typeof createDb>

  beforeAll(async () => {
    process.env.NUXT_SECRETS_KEY ||= randomBytes(32).toString('base64')
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    await setupAskSchema(db)
    // Running it again (a restart) rebuilds everything cleanly.
    await setupAskSchema(db)

    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Aric', role: 'owner', passwordHash: 'secret-hash' }).returning()
    const [client] = await db.insert(contacts).values({ type: 'company', displayName: 'Halcyon Robotics', companyName: 'Halcyon Robotics' }).returning()
    const [status] = await db.select().from(matterStatuses).limit(1)
    const [m] = await db.insert(matters).values({ clientId: client!.id, statusId: status!.id, openedOn: '2026-10-01', number: '0001', title: 'HALCYON word mark', billingMode: 'hourly', hourlyRateCents: 40000 }).returning()
    await db.insert(timeEntries).values({ matterId: m!.id, userId: user!.id, workedOn: '2026-11-02', minutes: 90, description: 'Clearance search review' })
    await db.transaction(tx => postEntry(tx, { date: '2026-11-03', memo: 'USPTO FEE', source: 'manual', userId: user!.id, lines: [{ account: 'client_costs_paid', debitCents: 35000 }, { account: 'operating_bank', creditCents: 35000 }] }))
  })
  afterAll(async () => {
    await closeAskReaders()
    await db?.$client.end()
  })

  it('builds every view, and each reads', async () => {
    for (const v of ASK_VIEWS) await db.execute(sql.raw(`select * from ask.${v.name} limit 1`))
  })

  it('lets the owner read the practice views and totals the ledger the natural way round', async () => {
    const reader = askReader('owner', url!)
    const time = await runAskQuery(reader, 'select client_name, hours, value_usd from time_entries')
    expect(time.columns).toEqual(['client_name', 'hours', 'value_usd'])
    expect(time.rows).toEqual([['Halcyon Robotics', '1.50', '600.00']])
    const spent = await runAskQuery(reader, `select sum(amount_usd) as spent from ledger_lines where account_type = 'expense'`)
    expect(spent.rows[0]![0]).toBe('350.00')
  })

  it('keeps the accountant to the money views', async () => {
    const reader = askReader('accountant', url!)
    expect(Number((await runAskQuery(reader, 'select count(*) from ledger_lines')).rows[0]![0])).toBe(2)
    await expect(runAskQuery(reader, 'select * from time_entries')).rejects.toThrow(/permission denied|does not exist/)
    await expect(runAskQuery(reader, 'select * from ask.matters')).rejects.toThrow(/permission denied/)
  })

  it('cannot reach the tables behind the views, secrets, or write anything', async () => {
    const reader = askReader('owner', url!)
    await expect(runAskQuery(reader, 'select password_hash from public.users')).rejects.toThrow(/permission denied/)
    await expect(runAskQuery(reader, 'select * from public.integrations')).rejects.toThrow(/permission denied/)
    await expect(runAskQuery(reader, `select set_config('role', 'jlpm', true)`)).rejects.toThrow(/permission denied|cannot set/)
    await expect(runAskQuery(reader, 'select 1; delete from public.users')).rejects.toThrow(/one SELECT/)
    await expect(runAskQuery(reader, 'delete from public.users')).rejects.toThrow(/Only SELECT/)
    await expect(runAskQuery(reader, 'with gone as (delete from public.users returning 1) select * from gone')).rejects.toThrow()
    await expect(runAskQuery(reader, `select pg_read_file('/etc/passwd')`)).rejects.toThrow(/permission denied/)
    // Straight to the database as the reader, bypassing the checks: still read only, and no rights.
    await expect(reader.unsafe('update public.users set name = $1', ['x'])).rejects.toThrow()
    await expect(reader.unsafe('create table ask.x (a int)', [])).rejects.toThrow()
    await expect(reader.unsafe('set role jlpm', [])).rejects.toThrow(/permission denied/)
    expect((await db.execute(sql`select name from users`))[0]!.name).toBe('Aric')
  })

  it('caps the rows sent back', async () => {
    const r = await runAskQuery(askReader('owner', url!), 'select g from generate_series(1, 500) g')
    expect(r.rowCount).toBe(200)
    expect(r.truncated).toBe(true)
  })

  it('answers through the query loop, passing errors back to Claude', async () => {
    const calls: Anthropic.Beta.MessageCreateParamsNonStreaming[] = []
    const script = [
      message([{ type: 'tool_use', id: 't1', name: 'run_query', input: { sql: 'select * from nowhere', purpose: 'oops' } }], 'tool_use'),
      message([{ type: 'tool_use', id: 't2', name: 'run_query', input: { sql: `select sum(amount_usd) from ledger_lines where memo ilike '%uspto%' and account_type = 'expense'`, purpose: 'USPTO fees in the books' } }], 'tool_use'),
      message([{ type: 'text', text: JSON.stringify({ answer: 'You spent $350.00 on USPTO fees.', table: null, caveats: null }) }], 'end_turn')
    ]
    const model: AskModel = async (p) => {
      calls.push(JSON.parse(JSON.stringify(p)))
      return script.shift()!
    }
    const reply = await askBooks({ question: 'What did we spend on USPTO fees?', history: [{ question: 'Hi', answer: 'Hello' }], role: 'accountant', reader: askReader('accountant', url!), model, today: '2026-12-19' })
    expect(reply.answer).toMatch(/\$350\.00/)
    expect(reply.queries).toHaveLength(2)
    expect(reply.queries[0]!.error).toMatch(/does not exist/)
    expect(reply.queries[1]).toMatchObject({ rowCount: 1, error: null })
    expect(calls).toHaveLength(3)
    expect(calls[0]!.model).toBe('claude-opus-5-5')
    expect(calls[0]!.messages[0]).toEqual({ role: 'user', content: 'Hi' })
    expect(calls[0]!.messages.at(-1)!.content).toMatch(/Today is 2026-12-19/)
    // The second request carries the first query's error back as a tool result.
    const back = calls[1]!.messages.at(-1)!.content as { is_error?: boolean }[]
    expect(back[0]!.is_error).toBe(true)
    const third = calls[2]!.messages.at(-1)!.content as { content: string }[]
    expect(third[0]!.content).toMatch(/350\.00/)
  })

  it('makes Claude answer after too many lookups', async () => {
    let n = 0
    const model: AskModel = async (p) => {
      n++
      if ((p.tool_choice as { type: string }).type === 'none') return message([{ type: 'text', text: JSON.stringify({ answer: 'Best I can tell.', table: null, caveats: 'Ran out of lookups.' }) }], 'end_turn')
      return message([{ type: 'tool_use', id: `t${n}`, name: 'run_query', input: { sql: 'select 1', purpose: 'again' } }], 'tool_use')
    }
    const reply = await askBooks({ question: 'Loop', history: [], role: 'owner', reader: askReader('owner', url!), model })
    expect(reply.caveats).toMatch(/lookups/)
    expect(n).toBe(13)
  })

  it('refuses an answer that is not in the agreed shape', async () => {
    const model: AskModel = async () => message([{ type: 'text', text: 'not json' }], 'end_turn')
    await expect(askBooks({ question: 'x', history: [], role: 'owner', reader: askReader('owner', url!), model })).rejects.toThrow(/incomplete/)
  })
})
