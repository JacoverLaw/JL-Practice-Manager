import { pgTable, pgEnum, uuid, text, boolean, timestamp, jsonb, bigserial, index } from 'drizzle-orm/pg-core'

export const userRole = pgEnum('user_role', ['owner', 'accountant'])

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  role: userRole('role').notNull(),
  passwordHash: text('password_hash').notNull(),
  /** AES-256-GCM encrypted TOTP secret, null until enrolment starts. */
  totpSecretEnc: text('totp_secret_enc'),
  totpEnabled: boolean('totp_enabled').notNull().default(false),
  disabled: boolean('disabled').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
})

/**
 * Append-only record of every change. A database trigger (see the
 * audit_log_immutable migration) rejects UPDATE and DELETE on this table.
 */
export const auditLog = pgTable('audit_log', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  userId: uuid('user_id').references(() => users.id),
  /** Email at the time of the event, kept even if the user is later renamed. */
  actor: text('actor').notNull(),
  action: text('action').notNull(),
  entity: text('entity').notNull(),
  entityId: text('entity_id'),
  before: jsonb('before'),
  after: jsonb('after'),
  ip: text('ip')
}, t => [
  index('audit_log_at_idx').on(t.at),
  index('audit_log_entity_idx').on(t.entity, t.entityId)
])

export type User = typeof users.$inferSelect
export type AuditEntry = typeof auditLog.$inferSelect
