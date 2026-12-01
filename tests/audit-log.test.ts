/**
 * Runs against a real Postgres database (TEST_DATABASE_URL) because the rule
 * under test lives in the database, not in application code.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { auditLog } from '../server/db/schema'

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('audit log is append-only', () => {
  let db: ReturnType<typeof createDb>

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    await db.insert(auditLog).values({ actor: 'test', action: 'test.created', entity: 'thing', entityId: '1' })
  })

  afterAll(async () => {
    await db.$client.end()
  })

  it('accepts new entries', async () => {
    await db.insert(auditLog).values({ actor: 'test', action: 'test.second', entity: 'thing' })
    const rows = await db.select().from(auditLog)
    expect(rows.length).toBe(2)
  })

  it('rejects an update', async () => {
    await expect(db.execute(sql`update audit_log set actor = 'someone else'`)).rejects.toThrow()
  })

  it('rejects a delete', async () => {
    await expect(db.execute(sql`delete from audit_log`)).rejects.toThrow()
  })

  it('rejects a truncate', async () => {
    await expect(db.execute(sql`truncate audit_log`)).rejects.toThrow()
  })

  it('still holds every entry afterwards', async () => {
    const rows = await db.select().from(auditLog)
    expect(rows.map(r => r.actor)).toEqual(['test', 'test'])
  })
})
