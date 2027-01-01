import { sql } from 'drizzle-orm'
import { customType, pgTable, pgEnum, uuid, text, boolean, timestamp, jsonb, bigserial, bigint, index, uniqueIndex, integer, numeric, date, primaryKey, check, type AnyPgColumn } from 'drizzle-orm/pg-core'
import type { LedesClient } from '../../shared/ledes'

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

// ── Practice: contacts and matters ─────────────────────────────────────────

export const contactType = pgEnum('contact_type', ['person', 'company'])
export const billingMode = pgEnum('billing_mode', ['hourly', 'flat_fee', 'mixed'])

export const contacts = pgTable('contacts', {
  id: uuid('id').primaryKey().defaultRandom(),
  type: contactType('type').notNull(),
  firstName: text('first_name'),
  lastName: text('last_name'),
  companyName: text('company_name'),
  /** "First Last" for a person, the company name for a company. Kept for search. */
  displayName: text('display_name').notNull(),
  /** For a person: the company they belong to, if it is also a contact. */
  companyId: uuid('company_id').references((): AnyPgColumn => contacts.id, { onDelete: 'set null' }),
  jobTitle: text('job_title'),
  email: text('email'),
  phone: text('phone'),
  address: text('address'),
  notes: text('notes'),
  archived: boolean('archived').notNull().default(false),
  /** Someone the firm buys from. Ticked by hand, or the first time a bill is entered for them. */
  isVendor: boolean('is_vendor').notNull().default(false),
  /** A vendor who should get a 1099 if paid enough in a year. */
  vendor1099: boolean('vendor_1099').notNull().default(false),
  /** Set on records copied from Clio: Clio's id, and Clio's last-changed time at the last copy. */
  clioId: bigint('clio_id', { mode: 'number' }).unique(),
  clioUpdatedAt: timestamp('clio_updated_at', { withTimezone: true }),
  /** The same client at Confido, made the first time a payment link is created for them. */
  confidoClientId: text('confido_client_id'),
  /** The same vendor at BILL, made the first time one of their bills is paid through BILL. */
  billVendorId: text('bill_vendor_id'),
  /** The vendor's recipient at Wise (a bank account saved there), used to pay them through Wise. */
  wiseRecipientId: text('wise_recipient_id'),
  /** The client's folder in Google Drive, holding one folder per matter. Followed by id, so a rename in Drive keeps the tie. */
  driveFolderId: text('drive_folder_id'),
  /** How this client takes LEDES e-billing files: format, client code. Null until one is set up. */
  ledes: jsonb('ledes').$type<LedesClient>(),
  /** What this client's matters are billed at per hour, in place of the firm's standard rate. Null follows the standard. */
  hourlyRateCents: integer('hourly_rate_cents'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  index('contacts_display_name_trgm').using('gin', sql`${t.displayName} gin_trgm_ops`)
])

export const matterStatuses = pgTable('matter_statuses', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull().unique(),
  color: text('color').notNull().default('neutral'),
  /** Closed statuses drop the matter out of default lists. */
  isClosed: boolean('is_closed').notNull().default(false),
  sort: integer('sort').notNull().default(0)
})

export const tags = pgTable('tags', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull().unique(),
  color: text('color').notNull().default('neutral')
})

/**
 * A standard package of work, such as a one-class trademark application for a
 * flat fee. Choosing one when opening a matter fills in the matter's details
 * and billing; the matter can still be changed afterwards.
 */
export const matterTemplates = pgTable('matter_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  /** Suggested matter title, e.g. "[MARK] word mark application". */
  titleHint: text('title_hint'),
  practiceArea: text('practice_area'),
  description: text('description'),
  billingMode: billingMode('billing_mode').notNull().default('flat_fee'),
  hourlyRateCents: integer('hourly_rate_cents'),
  flatFeeCents: integer('flat_fee_cents'),
  tagIds: jsonb('tag_ids').$type<string[]>().notNull().default([]),
  archived: boolean('archived').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
})

export const matters = pgTable('matters', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Human-readable number, YYYY-NNNN, assigned on creation and never reused. */
  number: text('number').notNull().unique(),
  title: text('title').notNull(),
  clientId: uuid('client_id').notNull().references(() => contacts.id),
  statusId: uuid('status_id').notNull().references(() => matterStatuses.id),
  practiceArea: text('practice_area'),
  description: text('description'),
  /** The client's own file or purchase order number for this work. */
  clientReference: text('client_reference'),
  billingMode: billingMode('billing_mode').notNull().default('hourly'),
  /** Money is stored as whole cents. This matter's own rate; null follows the client's rate, then the firm's standard (see utils/rates.ts). */
  hourlyRateCents: integer('hourly_rate_cents'),
  flatFeeCents: integer('flat_fee_cents'),
  responsibleUserId: uuid('responsible_user_id').references(() => users.id),
  /** The package this matter was opened from, kept for reporting. */
  templateId: uuid('template_id').references(() => matterTemplates.id, { onDelete: 'set null' }),
  openedOn: date('opened_on').notNull(),
  closedOn: date('closed_on'),
  clioId: bigint('clio_id', { mode: 'number' }).unique(),
  clioUpdatedAt: timestamp('clio_updated_at', { withTimezone: true }),
  /** The short name this matter goes by in Notion: its Client Hub page title and its task tag. */
  notionName: text('notion_name'),
  /** The Client Hub page holding this matter's notes. */
  notionPageId: text('notion_page_id'),
  /** The tag on this matter's tasks today, when it differs from the name. */
  notionTag: text('notion_tag'),
  /** The matter's folder in Google Drive, inside its client's folder. */
  driveFolderId: text('drive_folder_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  index('matters_client_idx').on(t.clientId),
  index('matters_title_trgm').using('gin', sql`${t.title} gin_trgm_ops`)
])

/** Hands out the next matter number inside a transaction. Only row 0 is used: numbers no longer restart each year. */
export const matterCounters = pgTable('matter_counters', {
  year: integer('year').primaryKey(),
  last: integer('last').notNull()
})

export const matterTags = pgTable('matter_tags', {
  matterId: uuid('matter_id').notNull().references(() => matters.id, { onDelete: 'cascade' }),
  tagId: uuid('tag_id').notNull().references(() => tags.id, { onDelete: 'cascade' })
}, t => [primaryKey({ columns: [t.matterId, t.tagId] })])

/** People and companies connected to a matter other than as its client. */
export const matterContacts = pgTable('matter_contacts', {
  matterId: uuid('matter_id').notNull().references(() => matters.id, { onDelete: 'cascade' }),
  contactId: uuid('contact_id').notNull().references(() => contacts.id),
  role: text('role').notNull()
}, t => [
  primaryKey({ columns: [t.matterId, t.contactId, t.role] }),
  index('matter_contacts_contact_idx').on(t.contactId)
])

/**
 * Who invoices, reminders and receipts are emailed to. A list belongs either to
 * a client (every matter of theirs) or to one matter, which then uses its own
 * list instead of the client's. Each row is a contact, whose current address is
 * used at send time, or a typed address such as a shared accounts mailbox.
 */
export const invoiceRecipients = pgTable('invoice_recipients', {
  id: uuid('id').primaryKey().defaultRandom(),
  clientId: uuid('client_id').references(() => contacts.id, { onDelete: 'cascade' }),
  matterId: uuid('matter_id').references(() => matters.id, { onDelete: 'cascade' }),
  contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'cascade' }),
  email: text('email'),
  /** Copied (Cc) rather than addressed (To). */
  cc: boolean('cc').notNull().default(false),
  sort: integer('sort').notNull().default(0)
}, t => [
  index('invoice_recipients_client_idx').on(t.clientId),
  index('invoice_recipients_matter_idx').on(t.matterId),
  check('invoice_recipients_one_owner', sql`(${t.clientId} is null) <> (${t.matterId} is null)`),
  check('invoice_recipients_who', sql`(${t.contactId} is null) <> (${t.email} is null)`)
])

/** The conflict search run when a matter was opened, kept as a permanent record. */
/**
 * Notes once kept in the app. Notes now live in Notion (see notion.ts); this
 * table is no longer read or written and stays only so nothing is lost.
 */
export const matterNotes = pgTable('matter_notes', {
  id: uuid('id').primaryKey().defaultRandom(),
  matterId: uuid('matter_id').notNull().references(() => matters.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').references(() => users.id),
  /** The day the note is about, which may be earlier than the day it was written. */
  notedOn: date('noted_on').notNull(),
  subject: text('subject').notNull().default(''),
  body: text('body').notNull(),
  /** Pinned notes stay at the top of the matter. */
  pinned: boolean('pinned').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, t => [index('matter_notes_matter_idx').on(t.matterId, t.notedOn)])

export const conflictChecks = pgTable('conflict_checks', {
  id: uuid('id').primaryKey().defaultRandom(),
  matterId: uuid('matter_id').references(() => matters.id, { onDelete: 'cascade' }),
  /** Set when the search was run for a prospective client, before any matter existed. */
  intakeId: uuid('intake_id').references((): AnyPgColumn => intakes.id, { onDelete: 'cascade' }),
  terms: jsonb('terms').$type<string[]>().notNull(),
  /** Snapshot of what the search returned at the time. */
  results: jsonb('results').notNull(),
  matchCount: integer('match_count').notNull(),
  notes: text('notes'),
  performedBy: uuid('performed_by').references(() => users.id),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow()
})

// ── Intake: prospective clients ────────────────────────────────────────────

/**
 * Where a prospective client stands. The first four are open and shown as
 * columns on the Intake board; the last three close the intake.
 */
export const intakeStage = pgEnum('intake_stage', ['inquiry', 'consult', 'engagement', 'ready', 'converted', 'not_hired', 'declined'])

/**
 * Someone who may hire the firm, from first contact until they become a client
 * or do not. The would-be client is an ordinary contact from the start, so a
 * prospect who never hires the firm still turns up in conflict checks.
 */
export const intakes = pgTable('intakes', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** The would-be client: a person, or a company. */
  contactId: uuid('contact_id').notNull().references(() => contacts.id),
  /** For a company: the person dealing with the firm, who signs the engagement letter. */
  personId: uuid('person_id').references(() => contacts.id, { onDelete: 'set null' }),
  /** What they need, in a few words. Becomes the matter title. */
  title: text('title').notNull(),
  stage: intakeStage('stage').notNull().default('inquiry'),
  /** How they found the firm: Referral, Website, Past client, Other. */
  source: text('source'),
  referredBy: text('referred_by'),
  description: text('description'),
  marks: text('marks'),
  goodsServices: text('goods_services'),
  deadline: text('deadline'),
  /** Others involved, by name, such as the owner of a conflicting mark. Searched in conflict checks. */
  otherParties: jsonb('other_parties').$type<{ name: string, role: string }[]>().notNull().default([]),
  consultAt: timestamp('consult_at', { withTimezone: true }),
  consultNotes: text('consult_notes'),
  /** Where the details came from: the Gmail message or the Google Form response read to start the prospect. */
  gmailMessageId: text('gmail_message_id'),
  formResponseId: text('form_response_id'),
  /** The Calendar event of the consult, and the Notion AI meeting note last read from it. */
  consultEventId: text('consult_event_id'),
  meetingNoteId: text('meeting_note_id'),
  /** The prospect's folder under Prospects in Drive, the engagement letter made there, and the signed copy found there. */
  driveFolderId: text('drive_folder_id'),
  letterDocId: text('letter_doc_id'),
  letterDocName: text('letter_doc_name'),
  letterMadeAt: timestamp('letter_made_at', { withTimezone: true }),
  signedFileId: text('signed_file_id'),
  signedFileName: text('signed_file_name'),
  /** A retainer paid into trust through a Confido link, recorded in trust when the matter is opened. */
  retainerCents: integer('retainer_cents'),
  retainerLinkId: text('retainer_link_id'),
  retainerLinkUrl: text('retainer_link_url'),
  retainerPaidCents: integer('retainer_paid_cents').notNull().default(0),
  retainerPaidOn: date('retainer_paid_on'),
  retainerTrustId: uuid('retainer_trust_id'),
  /** The fee quoted: a package, or the billing fields below. */
  templateId: uuid('template_id').references(() => matterTemplates.id, { onDelete: 'set null' }),
  billingMode: billingMode('billing_mode'),
  hourlyRateCents: integer('hourly_rate_cents'),
  flatFeeCents: integer('flat_fee_cents'),
  /** Set when the latest conflict check was reviewed and cleared; emptied when names change. */
  conflictClearedAt: timestamp('conflict_cleared_at', { withTimezone: true }),
  conflictClearedBy: uuid('conflict_cleared_by').references(() => users.id),
  letterSentAt: timestamp('letter_sent_at', { withTimezone: true }),
  letterSignedAt: timestamp('letter_signed_at', { withTimezone: true }),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closedReason: text('closed_reason'),
  /** The matter opened when the prospect became a client. */
  matterId: uuid('matter_id').references(() => matters.id, { onDelete: 'set null' }),
  createdBy: uuid('created_by').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  index('intakes_contact_idx').on(t.contactId),
  index('intakes_person_idx').on(t.personId),
  index('intakes_stage_idx').on(t.stage),
  uniqueIndex('intakes_form_response_idx').on(t.formResponseId)
])

/**
 * Time worked on a matter. `minutes` is what will be billed, already rounded
 * to the billing increment. `rateCents` is the matter's rate when the
 * entry is made, so a later rate change does not rewrite past work.
 */
export const timeEntries = pgTable('time_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  matterId: uuid('matter_id').notNull().references(() => matters.id),
  userId: uuid('user_id').notNull().references(() => users.id),
  workedOn: date('worked_on').notNull(),
  minutes: integer('minutes').notNull(),
  description: text('description').notNull().default(''),
  billable: boolean('billable').notNull().default(true),
  rateCents: integer('rate_cents'),
  /** Set on entries copied from Clio. `billedInClio` keeps already-invoiced work off new bills. */
  clioId: bigint('clio_id', { mode: 'number' }).unique(),
  clioUpdatedAt: timestamp('clio_updated_at', { withTimezone: true }),
  billedInClio: boolean('billed_in_clio').notNull().default(false),
  /** The invoice this entry is on. Null while it is still unbilled. */
  /** Written off in Clio before it was billed: kept for the record, never offered for billing. */
  writtenOff: boolean('written_off').notNull().default(false),
  invoiceId: uuid('invoice_id').references((): AnyPgColumn => invoices.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  index('time_entries_matter_idx').on(t.matterId, t.workedOn),
  index('time_entries_worked_on_idx').on(t.workedOn),
  check('time_entries_minutes_positive', sql`${t.minutes} > 0 and ${t.minutes} <= 1440`)
])

/**
 * A stopwatch. Any number can exist side by side; it is running when
 * `startedAt` is set, and `accumulatedSeconds` holds the time from earlier runs.
 */
export const timers = pgTable('timers', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  matterId: uuid('matter_id').references(() => matters.id, { onDelete: 'set null' }),
  description: text('description').notNull().default(''),
  accumulatedSeconds: integer('accumulated_seconds').notNull().default(0),
  startedAt: timestamp('started_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, t => [index('timers_user_idx').on(t.userId)])

/** hard: paid out to a third party (filing fees). soft: firm overhead passed on (copies, postage). */
export const expenseKind = pgEnum('expense_kind', ['hard', 'soft'])

export const expenses = pgTable('expenses', {
  id: uuid('id').primaryKey().defaultRandom(),
  matterId: uuid('matter_id').notNull().references(() => matters.id),
  userId: uuid('user_id').notNull().references(() => users.id),
  incurredOn: date('incurred_on').notNull(),
  amountCents: integer('amount_cents').notNull(),
  description: text('description').notNull().default(''),
  category: text('category'),
  kind: expenseKind('kind').notNull().default('hard'),
  billable: boolean('billable').notNull().default(true),
  vendorId: uuid('vendor_id').references(() => contacts.id),
  /** Set on entries copied from Clio. `billedInClio` keeps already-invoiced work off new bills. */
  clioId: bigint('clio_id', { mode: 'number' }).unique(),
  clioUpdatedAt: timestamp('clio_updated_at', { withTimezone: true }),
  billedInClio: boolean('billed_in_clio').notNull().default(false),
  /** The invoice this entry is on. Null while it is still unbilled. */
  /** Written off in Clio before it was billed: kept for the record, never offered for billing. */
  writtenOff: boolean('written_off').notNull().default(false),
  invoiceId: uuid('invoice_id').references((): AnyPgColumn => invoices.id, { onDelete: 'set null' }),
  /** Set on a bank or wire fee passed on to the client: the vendor payment it came with. Removing that payment removes it. */
  billPaymentId: uuid('bill_payment_id').references((): AnyPgColumn => billPayments.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  index('expenses_matter_idx').on(t.matterId, t.incurredOn),
  check('expenses_amount_positive', sql`${t.amountCents} > 0`)
])

const bytea = customType<{ data: Buffer, driverData: Buffer }>({ dataType: () => 'bytea' })

/**
 * A receipt or vendor invoice kept with an expense, as a PDF or a photo. The
 * file lives in the database so the usual database backup covers it. A file
 * uploaded before its expense is saved waits with no expense for a day.
 */
export const expenseFiles = pgTable('expense_files', {
  id: uuid('id').primaryKey().defaultRandom(),
  expenseId: uuid('expense_id').references(() => expenses.id, { onDelete: 'cascade' }),
  /** Kept with the vendor's expense record instead, for a cost with no matter or split across several. */
  billId: uuid('bill_id').references((): AnyPgColumn => bills.id, { onDelete: 'cascade' }),
  fileName: text('file_name').notNull(),
  contentType: text('content_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  data: bytea('data').notNull(),
  uploadedBy: uuid('uploaded_by').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, t => [index('expense_files_expense_idx').on(t.expenseId), index('expense_files_bill_idx').on(t.billId)])

// ── Billing ────────────────────────────────────────────────────────────────

export const invoiceStatus = pgEnum('invoice_status', ['draft', 'issued', 'paid', 'void'])
export const invoiceLineKind = pgEnum('invoice_line_kind', ['time', 'expense', 'flat_fee', 'adjustment'])
export const paymentMethod = pgEnum('payment_method', ['check', 'ach', 'card', 'wire', 'trust', 'other'])

/**
 * A bill to a client for one matter. It is a draft, freely editable, until it
 * is issued; issuing gives it a number and freezes its lines. The three totals
 * are kept in step with the lines and payments by `recalcInvoice`.
 */
export const invoices = pgTable('invoices', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Assigned when issued, never reused. */
  number: text('number').unique(),
  matterId: uuid('matter_id').notNull().references(() => matters.id),
  clientId: uuid('client_id').notNull().references(() => contacts.id),
  status: invoiceStatus('status').notNull().default('draft'),
  issuedOn: date('issued_on'),
  dueOn: date('due_on'),
  /** Shown to the client on the invoice. */
  notes: text('notes'),
  discountCents: integer('discount_cents').notNull().default(0),
  discountNote: text('discount_note'),
  subtotalCents: integer('subtotal_cents').notNull().default(0),
  totalCents: integer('total_cents').notNull().default(0),
  paidCents: integer('paid_cents').notNull().default(0),
  /** Written off or credited after issue. Already taken out of totalCents, so total less paid is always what is owed. */
  creditedCents: integer('credited_cents').notNull().default(0),
  voidReason: text('void_reason'),
  /** Set on a bill copied from Clio, so importing again updates it rather than duplicating it. */
  clioId: bigint('clio_id', { mode: 'number' }).unique(),
  clioUpdatedAt: timestamp('clio_updated_at', { withTimezone: true }),
  createdBy: uuid('created_by').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  index('invoices_matter_idx').on(t.matterId),
  index('invoices_status_idx').on(t.status),
  check('invoices_amounts_sane', sql`${t.discountCents} >= 0 and ${t.totalCents} >= 0 and ${t.paidCents} >= 0`)
])

/**
 * One line of an invoice. Time and expense lines point at the entry they bill;
 * the description and amounts are copied here so an issued invoice never changes.
 */
export const invoiceLines = pgTable('invoice_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  invoiceId: uuid('invoice_id').notNull().references(() => invoices.id, { onDelete: 'cascade' }),
  kind: invoiceLineKind('kind').notNull(),
  timeEntryId: uuid('time_entry_id').references(() => timeEntries.id, { onDelete: 'set null' }),
  expenseId: uuid('expense_id').references(() => expenses.id, { onDelete: 'set null' }),
  date: date('date'),
  description: text('description').notNull().default(''),
  minutes: integer('minutes'),
  rateCents: integer('rate_cents'),
  /** May be negative on an adjustment line (a credit). */
  amountCents: integer('amount_cents').notNull(),
  /** The line that makes a copied Clio bill add up to Clio's total. Rebuilt on each import. */
  clioBalancing: boolean('clio_balancing').notNull().default(false),
  /** UTBMS codes for LEDES files. They label the line for the client's portal, so they can still change once issued. */
  taskCode: text('task_code'),
  activityCode: text('activity_code'),
  expenseCode: text('expense_code'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, t => [index('invoice_lines_invoice_idx').on(t.invoiceId)])

/** Hands out invoice numbers inside a transaction, like matter numbers. */
export const invoiceCounters = pgTable('invoice_counters', {
  key: text('key').primaryKey(),
  last: integer('last').notNull()
})

/** Money received against an invoice. */
export const payments = pgTable('payments', {
  id: uuid('id').primaryKey().defaultRandom(),
  invoiceId: uuid('invoice_id').notNull().references(() => invoices.id),
  receivedOn: date('received_on').notNull(),
  amountCents: integer('amount_cents').notNull(),
  method: paymentMethod('method').notNull(),
  reference: text('reference'),
  notes: text('notes'),
  /** The amount Clio showed as paid on a copied bill. Replaced when the bill is imported again. */
  fromClio: boolean('from_clio').notNull().default(false),
  /** Clio's id for the payment (its allocation to this bill), when it was copied one by one. */
  clioId: bigint('clio_id', { mode: 'number' }).unique(),
  /** The trust withdrawal that paid this, when the money came from the client's trust funds. */
  trustTransactionId: uuid('trust_transaction_id').references((): AnyPgColumn => trustTransactions.id),
  /** The entry in the books for this receipt. Amounts copied from Clio have none. */
  journalEntryId: uuid('journal_entry_id').references((): AnyPgColumn => journalEntries.id),
  /** The bank deposit this payment was recorded from, so undoing that match takes the payment back off the invoice. */
  bankTransactionId: uuid('bank_transaction_id').references((): AnyPgColumn => bankTransactions.id, { onDelete: 'set null' }),
  /** The Confido transaction this was recorded from, so checking again never records it twice. */
  onlineTransactionId: text('online_transaction_id').unique(),
  /** Confido's id for the deposit that carried it to the bank; payments in one deposit are matched to that bank line together. */
  onlineDepositId: text('online_deposit_id'),
  createdBy: uuid('created_by').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  index('payments_invoice_idx').on(t.invoiceId),
  check('payments_amount_positive', sql`${t.amountCents} > 0`)
])

/**
 * An amount taken off an issued invoice that was not money received: a
 * write-off, or a credit note copied from Clio. Never entered in the books:
 * on cash basis, money that did not arrive was never income.
 */
export const invoiceCredits = pgTable('invoice_credits', {
  id: uuid('id').primaryKey().defaultRandom(),
  invoiceId: uuid('invoice_id').notNull().references(() => invoices.id, { onDelete: 'cascade' }),
  creditedOn: date('credited_on').notNull(),
  amountCents: integer('amount_cents').notNull(),
  reason: text('reason').notNull().default(''),
  /** Clio's id for the credit (its allocation to this bill). Rows with one are replaced when the bill is imported again. */
  clioId: bigint('clio_id', { mode: 'number' }).unique(),
  /** The bank deposit that paid the rest of the invoice, when the shortfall was written off there; undoing that deposit takes the write-off back too. */
  bankTransactionId: uuid('bank_transaction_id').references((): AnyPgColumn => bankTransactions.id, { onDelete: 'set null' }),
  createdBy: uuid('created_by').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  index('invoice_credits_invoice_idx').on(t.invoiceId),
  check('invoice_credits_amount_positive', sql`${t.amountCents} > 0`)
])

/**
 * A Confido page where the client pays an invoice online. One open link per
 * invoice; its amount follows the balance due. `status`: 'open' (waiting for
 * payment), 'paid', 'cancelled' (the invoice was paid another way or voided).
 * `problem` holds a returned or refunded payment that needs a person to look.
 */
export const paymentLinks = pgTable('payment_links', {
  id: uuid('id').primaryKey().defaultRandom(),
  invoiceId: uuid('invoice_id').notNull().references(() => invoices.id),
  provider: text('provider').notNull().default('confido'),
  externalId: text('external_id').notNull().unique(),
  url: text('url').notNull(),
  amountCents: integer('amount_cents').notNull(),
  status: text('status').notNull().default('open'),
  problem: text('problem'),
  checkedAt: timestamp('checked_at', { withTimezone: true }),
  createdBy: uuid('created_by').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  index('payment_links_invoice_idx').on(t.invoiceId),
  uniqueIndex('payment_links_one_open').on(t.invoiceId).where(sql`${t.status} = 'open'`),
  check('payment_links_status', sql`${t.status} in ('open', 'paid', 'cancelled')`)
])

export const accountType = pgEnum('account_type', ['asset', 'liability', 'equity', 'income', 'expense'])

/**
 * The chart of accounts. Accounts the app posts to by itself carry a
 * `systemKey` ('operating_bank', 'trust_bank', 'client_trust_funds',
 * 'fee_income') and cannot be removed.
 */
export const ledgerAccounts = pgTable('ledger_accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  type: accountType('type').notNull(),
  systemKey: text('system_key').unique(),
  archived: boolean('archived').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
})

/**
 * One balanced entry in the books. Entries are never edited or deleted: a
 * mistake is undone by a second entry that reverses the first (`reversesId`).
 * The database refuses an entry whose debits and credits differ.
 */
export const journalEntries = pgTable('journal_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  date: date('date').notNull(),
  memo: text('memo').notNull().default(''),
  /** What made the entry: 'trust' | 'payment' | 'manual' | 'bank' | 'bill' | 'payroll'. */
  source: text('source').notNull(),
  reversesId: uuid('reverses_id').references((): AnyPgColumn => journalEntries.id).unique(),
  createdBy: uuid('created_by').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, t => [index('journal_entries_date_idx').on(t.date)])

export const journalLines = pgTable('journal_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  entryId: uuid('entry_id').notNull().references(() => journalEntries.id),
  accountId: uuid('account_id').notNull().references(() => ledgerAccounts.id),
  debitCents: bigint('debit_cents', { mode: 'number' }).notNull().default(0),
  creditCents: bigint('credit_cents', { mode: 'number' }).notNull().default(0),
  matterId: uuid('matter_id').references(() => matters.id),
  clientId: uuid('client_id').references(() => contacts.id)
}, t => [
  index('journal_lines_entry_idx').on(t.entryId),
  index('journal_lines_account_idx').on(t.accountId),
  check('journal_lines_one_side', sql`(${t.debitCents} > 0 and ${t.creditCents} = 0) or (${t.creditCents} > 0 and ${t.debitCents} = 0)`)
])

export const trustKind = pgEnum('trust_kind', ['deposit', 'disbursement', 'invoice_payment', 'reversal'])

/**
 * Money moving in or out of the trust (IOLTA) account for one client matter.
 * `amountCents` is positive for money in and negative for money out. Rows are
 * never edited or deleted; a mistake is undone by a 'reversal' row. The
 * database refuses any row that would take a matter's balance below zero on
 * any day.
 */
export const trustTransactions = pgTable('trust_transactions', {
  id: uuid('id').primaryKey().defaultRandom(),
  matterId: uuid('matter_id').notNull().references(() => matters.id),
  clientId: uuid('client_id').notNull().references(() => contacts.id),
  kind: trustKind('kind').notNull(),
  date: date('date').notNull(),
  amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
  /** Who paid the money in, or who it was paid out to. */
  party: text('party').notNull().default(''),
  method: text('method'),
  reference: text('reference'),
  memo: text('memo').notNull().default(''),
  invoiceId: uuid('invoice_id').references(() => invoices.id),
  reversesId: uuid('reverses_id').references((): AnyPgColumn => trustTransactions.id).unique(),
  journalEntryId: uuid('journal_entry_id').notNull().references(() => journalEntries.id),
  createdBy: uuid('created_by').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  index('trust_transactions_matter_idx').on(t.matterId, t.date),
  index('trust_transactions_client_idx').on(t.clientId),
  check('trust_transactions_sign', sql`${t.amountCents} <> 0 and (${t.kind} = 'reversal' or (${t.kind} = 'deposit') = (${t.amountCents} > 0))`)
])

/**
 * One reconciliation of the trust account against a bank statement. While
 * 'draft' its ticks can change; once 'completed' it is a fixed record, and
 * the figures saved on it are what was true on that day.
 */
export const trustReconciliations = pgTable('trust_reconciliations', {
  id: uuid('id').primaryKey().defaultRandom(),
  statementDate: date('statement_date').notNull(),
  statementBalanceCents: bigint('statement_balance_cents', { mode: 'number' }).notNull(),
  /** draft | completed */
  status: text('status').notNull().default('draft'),
  notes: text('notes'),
  /** The figures at completion: { bookCents, ledgerCents, booksCents, outstandingInCents, outstandingOutCents, adjustedBankCents, matters: [...] }. */
  result: jsonb('result'),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  createdBy: uuid('created_by').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, t => [index('trust_reconciliations_date_idx').on(t.statementDate)])

/** A trust entry ticked as having appeared on the bank statement. An entry clears once. */
export const trustReconciliationItems = pgTable('trust_reconciliation_items', {
  reconciliationId: uuid('reconciliation_id').notNull().references(() => trustReconciliations.id, { onDelete: 'cascade' }),
  transactionId: uuid('transaction_id').notNull().references(() => trustTransactions.id).unique()
}, t => [primaryKey({ columns: [t.reconciliationId, t.transactionId] })])

/** A real account at the bank whose transactions are brought in: operating, the credit card, or client trust. */
export const bankAccounts = pgTable('bank_accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  /** checking | credit_card | trust. A trust account's lines can only be matched to trust entries, never entered directly. */
  kind: text('kind').notNull(),
  ledgerAccountId: uuid('ledger_account_id').notNull().references(() => ledgerAccounts.id).unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
})

/** One file of transactions brought in from the bank. */
export const bankImports = pgTable('bank_imports', {
  id: uuid('id').primaryKey().defaultRandom(),
  bankAccountId: uuid('bank_account_id').notNull().references(() => bankAccounts.id),
  fileName: text('file_name').notNull().default(''),
  rowsRead: integer('rows_read').notNull(),
  added: integer('added').notNull(),
  duplicates: integer('duplicates').notNull(),
  userId: uuid('user_id').references(() => users.id),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow()
})

/**
 * A line from the bank. `amountCents` is as the bank reports it: negative is
 * money out (a payment from checking, a charge on the card), positive is
 * money in. The line itself never changes; `status` says what was done with it:
 * 'new' (to review), 'posted' (entered in the books by `journalEntryId`),
 * 'matched' (tied to entries already in the books), or 'ignored'.
 */
export const bankTransactions = pgTable('bank_transactions', {
  id: uuid('id').primaryKey().defaultRandom(),
  bankAccountId: uuid('bank_account_id').notNull().references(() => bankAccounts.id),
  importId: uuid('import_id').references(() => bankImports.id),
  postedOn: date('posted_on').notNull(),
  description: text('description').notNull(),
  amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
  checkNumber: text('check_number'),
  bankType: text('bank_type'),
  /** Identifies the line within its account, so bringing the same file in twice adds nothing. */
  fingerprint: text('fingerprint').notNull(),
  status: text('status').notNull().default('new'),
  journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
  /** The category a rule proposes; nothing is posted until a person accepts it. */
  suggestedAccountId: uuid('suggested_account_id').references(() => ledgerAccounts.id),
  /** Who was paid, or who paid. Kept through an undo; it is a fact about the line, not about the books. */
  payeeId: uuid('payee_id').references(() => contacts.id, { onDelete: 'set null' }),
  /** The client cost on a matter that entering this line created, so it reaches the client's next invoice. */
  expenseId: uuid('expense_id').references(() => expenses.id, { onDelete: 'set null' }),
  /** The expense was already on the matter (from Clio or entered by hand) and this line paid it: undo unlinks it and keeps it. */
  paidExistingExpense: boolean('paid_existing_expense').notNull().default(false),
  note: text('note'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  index('bank_transactions_account_idx').on(t.bankAccountId, t.status, t.postedOn),
  check('bank_transactions_amount', sql`${t.amountCents} <> 0`),
  check('bank_transactions_status', sql`${t.status} in ('new', 'posted', 'matched', 'ignored')`)
])

/** Ties a bank line to a line already in the books. A books line can be claimed by one bank line only. */
export const bankMatches = pgTable('bank_matches', {
  bankTransactionId: uuid('bank_transaction_id').notNull().references(() => bankTransactions.id, { onDelete: 'cascade' }),
  journalLineId: uuid('journal_line_id').notNull().references(() => journalLines.id).unique()
}, t => [primaryKey({ columns: [t.bankTransactionId, t.journalLineId] })])

/**
 * "When a bank line fits these conditions, suggest this account (and payee)."
 * Every condition set must hold. An empty text matches any description, so a
 * rule can go by amount alone.
 */
export const bankRules = pgTable('bank_rules', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** The text to look for in the bank's description, compared without regard to case. */
  contains: text('contains').notNull(),
  /** How `contains` is compared: anywhere in the description, at its start, or the whole of it. */
  textMatch: text('text_match').notNull().default('contains'),
  /** any | in (money in) | out (money out) */
  direction: text('direction').notNull().default('any'),
  /** Amount range, in cents, ignoring the sign. Either end may be left open. */
  minCents: integer('min_cents'),
  maxCents: integer('max_cents'),
  /** Limits the rule to one bank account; null applies it to all. */
  bankAccountId: uuid('bank_account_id').references(() => bankAccounts.id, { onDelete: 'cascade' }),
  accountId: uuid('account_id').notNull().references(() => ledgerAccounts.id),
  payeeId: uuid('payee_id').references(() => contacts.id, { onDelete: 'set null' }),
  /** A rule can be switched off without forgetting it. */
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  check('bank_rules_text_match', sql`${t.textMatch} in ('contains', 'starts', 'exact')`),
  check('bank_rules_direction', sql`${t.direction} in ('any', 'in', 'out')`),
  check('bank_rules_amounts', sql`(${t.minCents} is null or ${t.minCents} >= 0) and (${t.maxCents} is null or ${t.maxCents} >= 0) and (${t.minCents} is null or ${t.maxCents} is null or ${t.minCents} <= ${t.maxCents})`),
  // A rule with no text and no amounts would fit every line.
  check('bank_rules_some_condition', sql`btrim(${t.contains}) <> '' or ${t.minCents} is not null or ${t.maxCents} is not null`)
])

/**
 * One bank sign-in connected through Plaid (one Chase login covers operating,
 * IOLTA and the card). Plaid's access token is kept encrypted. `cursor` is
 * where the last transactions sync left off.
 */
export const plaidItems = pgTable('plaid_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  itemId: text('item_id').notNull().unique(),
  accessTokenEnc: text('access_token_enc').notNull(),
  institutionName: text('institution_name').notNull().default(''),
  cursor: text('cursor'),
  /** ok | login_required | error */
  status: text('status').notNull().default('ok'),
  lastError: text('last_error'),
  lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
})

/**
 * An account at the bank as Plaid reports it. Its transactions go to the Bank
 * tab only once it is tied to one of our bank accounts, and only from `startsOn`.
 */
export const plaidAccounts = pgTable('plaid_accounts', {
  /** Plaid's account_id. */
  id: text('id').primaryKey(),
  itemId: uuid('item_id').notNull().references(() => plaidItems.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  mask: text('mask'),
  type: text('type'),
  subtype: text('subtype'),
  bankAccountId: uuid('bank_account_id').references(() => bankAccounts.id, { onDelete: 'set null' }).unique(),
  startsOn: date('starts_on'),
  /** As the bank reports it: money in the account, or owed on a card. */
  currentCents: bigint('current_cents', { mode: 'number' }),
  availableCents: bigint('available_cents', { mode: 'number' }),
  balanceAt: timestamp('balance_at', { withTimezone: true })
})

/**
 * Every transaction Plaid has sent, pending or posted, as last reported.
 * Posted ones on a tied account become bank lines; `bankTransactionId` is that
 * line (or a line already brought in from a file for the same day and amount).
 * Pending ones are only shown.
 */
export const plaidTransactions = pgTable('plaid_transactions', {
  /** Plaid's transaction_id. */
  id: text('id').primaryKey(),
  plaidAccountId: text('plaid_account_id').notNull().references(() => plaidAccounts.id, { onDelete: 'cascade' }),
  date: date('date').notNull(),
  description: text('description').notNull(),
  /** Our sign: negative is money out or a charge on the card. */
  amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
  pending: boolean('pending').notNull(),
  checkNumber: text('check_number'),
  bankTransactionId: uuid('bank_transaction_id').references(() => bankTransactions.id, { onDelete: 'set null' }).unique(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, t => [index('plaid_transactions_account_idx').on(t.plaidAccountId, t.pending, t.date)])

/**
 * A finished check of a bank account against its statement: on that date the
 * statement balance and the books agreed once timing items were allowed for.
 * `result` keeps the figures and the items as they stood.
 */
export const bankReconciliations = pgTable('bank_reconciliations', {
  id: uuid('id').primaryKey().defaultRandom(),
  bankAccountId: uuid('bank_account_id').notNull().references(() => bankAccounts.id),
  statementDate: date('statement_date').notNull(),
  /** As printed on the statement: the balance for checking, the amount owed for a card. */
  statementBalanceCents: bigint('statement_balance_cents', { mode: 'number' }).notNull(),
  result: jsonb('result').notNull(),
  completedBy: uuid('completed_by').references(() => users.id),
  completedAt: timestamp('completed_at', { withTimezone: true }).notNull().defaultNow()
}, t => [index('bank_reconciliations_account_idx').on(t.bankAccountId, t.statementDate)])

/**
 * Connections to outside services, one row each (key 'clio', later others).
 * Keys, secrets and tokens live only in `secretsEnc`, encrypted with
 * NUXT_SECRETS_KEY; the other columns are safe to show on screen.
 */
// ── Accounts payable ───────────────────────────────────────────────────────

/**
 * A bill from a vendor. The books are kept on the cash basis, so a bill posts
 * nothing by itself; each payment of it does.
 */
export const bills = pgTable('bills', {
  id: uuid('id').primaryKey().defaultRandom(),
  vendorId: uuid('vendor_id').notNull().references(() => contacts.id),
  /** The vendor's own invoice number. */
  number: text('number'),
  billedOn: date('billed_on').notNull(),
  dueOn: date('due_on'),
  memo: text('memo'),
  totalCents: integer('total_cents').notNull(),
  paidCents: integer('paid_cents').notNull().default(0),
  /** open | paid | void */
  status: text('status').notNull().default('open'),
  /** The same bill at BILL, once it has been sent there to pay. */
  billExternalId: text('bill_external_id'),
  /**
   * Set when someone says it is paid but the money has not reached the books
   * yet: it waits for its bank or card line, which records the payment.
   */
  markedPaidOn: date('marked_paid_on'),
  /** The account it was said to be paid from, to find its bank line. */
  markedPaidFrom: uuid('marked_paid_from').references(() => bankAccounts.id),
  /**
   * The currency on the vendor's invoice. In another currency than USD,
   * `foreignTotal` is what the invoice says and `rate` the dollars for one
   * unit of it: an estimate until it is paid, then what it actually cost.
   * The books stay in dollars, so `totalCents` is always the USD amount.
   */
  currency: text('currency').notNull().default('USD'),
  foreignTotal: numeric('foreign_total', { precision: 18, scale: 2 }),
  rate: numeric('rate', { precision: 18, scale: 8 }),
  createdBy: uuid('created_by').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  index('bills_vendor_idx').on(t.vendorId),
  index('bills_status_idx').on(t.status, t.dueOn),
  check('bills_amounts_sane', sql`${t.totalCents} > 0 and ${t.paidCents} >= 0 and ${t.paidCents} <= ${t.totalCents}`),
  check('bills_status', sql`${t.status} in ('open', 'paid', 'void')`),
  check('bills_currency', sql`${t.currency} ~ '^[A-Z]{3}$' and (${t.currency} = 'USD') = (${t.foreignTotal} is null) and (${t.foreignTotal} is null or (${t.foreignTotal} > 0 and ${t.rate} > 0))`)
])

/** What a bill is for. A line on a matter also puts a billable cost on that matter. */
export const billLines = pgTable('bill_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  billId: uuid('bill_id').notNull().references(() => bills.id, { onDelete: 'cascade' }),
  position: integer('position').notNull().default(0),
  accountId: uuid('account_id').notNull().references(() => ledgerAccounts.id),
  description: text('description').notNull().default(''),
  amountCents: integer('amount_cents').notNull(),
  matterId: uuid('matter_id').references(() => matters.id),
  expenseId: uuid('expense_id').references(() => expenses.id, { onDelete: 'set null' }),
  /** On a bill in another currency: this line in that currency, as on the vendor's invoice. */
  foreignAmount: numeric('foreign_amount', { precision: 18, scale: 2 })
}, t => [
  index('bill_lines_bill_idx').on(t.billId),
  check('bill_lines_amount_positive', sql`${t.amountCents} > 0`)
])

/** Money paid toward a bill, from the operating account or the credit card. */
export const billPayments = pgTable('bill_payments', {
  id: uuid('id').primaryKey().defaultRandom(),
  billId: uuid('bill_id').notNull().references(() => bills.id),
  paidOn: date('paid_on').notNull(),
  amountCents: integer('amount_cents').notNull(),
  /** Null when the owner paid it personally: then it is owed back to them (2300). */
  bankAccountId: uuid('bank_account_id').references(() => bankAccounts.id),
  paidPersonally: boolean('paid_personally').notNull().default(false),
  reference: text('reference'),
  /** Null once the 2026 trial books were cleared: the payment stands, its entry is gone. */
  journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
  /** The bank or card line this payment was recorded from, so undoing that match takes the payment back off the bill. */
  bankTransactionId: uuid('bank_transaction_id').references(() => bankTransactions.id, { onDelete: 'set null' }),
  /** How it was sent: ach, same_day_ach, wire, intl_wire, check, card, zelle or other. Null on payments recorded before this was asked. */
  method: text('method'),
  /** The bank's or BILL's charge for sending it, on top of the amount. Entered on its own bank line in the same entry. */
  feeCents: integer('fee_cents').notNull().default(0),
  /**
   * Payments of several bills made with one payment (one check, one wire, one
   * BILL or Wise payment) share this, so the single bank line finds them all.
   */
  paymentGroup: uuid('payment_group'),
  createdBy: uuid('created_by').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  index('bill_payments_bill_idx').on(t.billId),
  index('bill_payments_group_idx').on(t.paymentGroup),
  check('bill_payments_amount_positive', sql`${t.amountCents} > 0`),
  check('bill_payments_fee_sane', sql`${t.feeCents} >= 0`)
])

/**
 * A payment asked of BILL. It posts nothing until BILL takes the money from
 * the bank; then it becomes a bill payment, which the bank line confirms.
 */
export const vendorPaymentOrders = pgTable('vendor_payment_orders', {
  id: uuid('id').primaryKey().defaultRandom(),
  billId: uuid('bill_id').notNull().references(() => bills.id),
  provider: text('provider').notNull().default('bill'),
  /** BILL's payment id, or wise:<transfer id>. One payment covering several bills has an order for each bill. */
  externalId: text('external_id').notNull(),
  /** Shared by the orders of one payment that covers several bills, and passed on to their bill payments. */
  paymentGroup: uuid('payment_group'),
  amountCents: integer('amount_cents').notNull(),
  feeCents: integer('fee_cents').notNull().default(0),
  method: text('method').notNull(),
  processOn: date('process_on').notNull(),
  /** scheduled | processing | paid | failed | canceled */
  status: text('status').notNull().default('scheduled'),
  /** BILL's own word for where it stands, e.g. SCHEDULED, PROCESSED, SENT, CLEARED. */
  providerStatus: text('provider_status'),
  /** What went wrong, in words, when BILL reports a failure or a return. */
  problem: text('problem'),
  /** Paid in another currency (Wise): what the vendor received, and the rate it was bought at. */
  targetCurrency: text('target_currency'),
  targetAmount: numeric('target_amount', { precision: 18, scale: 4 }),
  rate: numeric('rate', { precision: 18, scale: 8 }),
  /** The bill payment made when the money left the bank. */
  billPaymentId: uuid('bill_payment_id').references(() => billPayments.id, { onDelete: 'set null' }),
  createdBy: uuid('created_by').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  checkedAt: timestamp('checked_at', { withTimezone: true })
}, t => [
  index('vendor_payment_orders_bill_idx').on(t.billId),
  uniqueIndex('vendor_payment_orders_external_bill_uq').on(t.externalId, t.billId),
  index('vendor_payment_orders_status_idx').on(t.status),
  check('vendor_payment_orders_amount_positive', sql`${t.amountCents} > 0`),
  check('vendor_payment_orders_status', sql`${t.status} in ('scheduled', 'processing', 'paid', 'failed', 'canceled')`)
])

// ── Payroll ────────────────────────────────────────────────────────────────

/**
 * One payroll run from Gusto. Entered in the books in one entry on the day the
 * money left the bank, with a separate bank line for each withdrawal Gusto made
 * so each can be matched to its own line on the bank statement.
 */
export const payrollRuns = pgTable('payroll_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** gusto (read from Gusto's report) | manual (typed in) */
  provider: text('provider').notNull().default('manual'),
  checkDate: date('check_date').notNull(),
  debitDate: date('debit_date').notNull(),
  periodStart: date('period_start'),
  periodEnd: date('period_end'),
  bankAccountId: uuid('bank_account_id').notNull().references(() => bankAccounts.id),
  grossCents: integer('gross_cents').notNull(),
  employeeTaxesCents: integer('employee_taxes_cents').notNull(),
  deductionsCents: integer('deductions_cents').notNull(),
  reimbursementsCents: integer('reimbursements_cents').notNull(),
  netPayCents: integer('net_pay_cents').notNull(),
  employerTaxesCents: integer('employer_taxes_cents').notNull(),
  employerContributionsCents: integer('employer_contributions_cents').notNull(),
  /** Left owed in Payroll liabilities: deductions and contributions not paid through Gusto. */
  liabilityCents: integer('liability_cents').notNull().default(0),
  /** Each withdrawal Gusto made: [{ label, amountCents }]. */
  withdrawals: jsonb('withdrawals').$type<{ label: string, amountCents: number }[]>().notNull(),
  reimbursementAccountId: uuid('reimbursement_account_id').references(() => ledgerAccounts.id),
  journalEntryId: uuid('journal_entry_id').notNull().references(() => journalEntries.id),
  /** posted | void */
  status: text('status').notNull().default('posted'),
  fileName: text('file_name'),
  memo: text('memo'),
  voidReason: text('void_reason'),
  createdBy: uuid('created_by').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  voidedAt: timestamp('voided_at', { withTimezone: true })
}, t => [
  index('payroll_runs_check_date_idx').on(t.checkDate),
  check('payroll_runs_status', sql`${t.status} in ('posted', 'void')`),
  check('payroll_runs_amounts_sane', sql`${t.grossCents} >= 0 and ${t.netPayCents} >= 0 and ${t.liabilityCents} >= 0`)
])

/** One person's pay in a run. */
export const payrollRunLines = pgTable('payroll_run_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  runId: uuid('run_id').notNull().references(() => payrollRuns.id, { onDelete: 'cascade' }),
  position: integer('position').notNull().default(0),
  employeeName: text('employee_name').notNull(),
  wageAccountId: uuid('wage_account_id').notNull().references(() => ledgerAccounts.id),
  grossCents: integer('gross_cents').notNull(),
  employeeTaxesCents: integer('employee_taxes_cents').notNull(),
  deductionsCents: integer('deductions_cents').notNull(),
  reimbursementsCents: integer('reimbursements_cents').notNull(),
  netPayCents: integer('net_pay_cents').notNull(),
  employerTaxesCents: integer('employer_taxes_cents').notNull(),
  employerContributionsCents: integer('employer_contributions_cents').notNull()
}, t => [index('payroll_run_lines_run_idx').on(t.runId)])

export const integrations = pgTable('integrations', {
  key: text('key').primaryKey(),
  secretsEnc: text('secrets_enc'),
  /** Who the connection is signed in as, e.g. the Clio user's name. */
  accountLabel: text('account_label'),
  connectedAt: timestamp('connected_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
})

/** One row per completed copy from Clio, with what it did. */
export const clioImports = pgTable('clio_imports', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').references(() => users.id),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  summary: jsonb('summary').notNull()
})

/** Firm-wide settings, one JSON value per key ('invoice', 'invoice_logo', 'email', 'books'). Nothing secret. */
export const appSettings = pgTable('app_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
})

/** Wording for emails to clients. Several may exist for each kind of message. */
export const emailTemplates = pgTable('email_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** invoice | reminder | receipt */
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, t => [index('email_templates_kind_idx').on(t.kind)])

/** Every email the app sent or tried to send, exactly as it went out. */
export const emailLog = pgTable('email_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  invoiceId: uuid('invoice_id').references(() => invoices.id, { onDelete: 'set null' }),
  kind: text('kind').notNull(),
  templateName: text('template_name'),
  toAddresses: text('to_addresses').notNull(),
  ccAddresses: text('cc_addresses'),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  attachment: text('attachment'),
  /** sent | failed */
  status: text('status').notNull(),
  error: text('error'),
  sentBy: uuid('sent_by').references(() => users.id),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow()
}, t => [index('email_log_invoice_idx').on(t.invoiceId, t.at)])

export type Contact = typeof contacts.$inferSelect
export type Matter = typeof matters.$inferSelect

// ── Time capture from Gmail and Google Calendar ────────────────────────────

export const captureSource = pgEnum('capture_source', ['gmail', 'calendar'])
export const captureStatus = pgEnum('capture_status', ['pending', 'accepted', 'dismissed'])

/**
 * A sent email or calendar event read when time was captured for a day. Kept so
 * one already turned into time, or dismissed, is not offered again. Only the
 * subject, a short snippet and the addresses are stored, never the body.
 */
export const captureItems = pgTable('capture_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  source: captureSource('source').notNull(),
  /** Gmail's message id or Calendar's event id (with the start time for a repeating event). */
  externalId: text('external_id').notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  workedOn: date('worked_on').notNull(),
  subject: text('subject').notNull().default(''),
  snippet: text('snippet').notNull().default(''),
  people: jsonb('people').$type<{ email: string, name: string | null }[]>().notNull().default([]),
  durationMinutes: integer('duration_minutes'),
  isCall: boolean('is_call').notNull().default(false),
  /** The matter it seemed to belong to when it was read, and why. */
  matterId: uuid('matter_id').references(() => matters.id, { onDelete: 'set null' }),
  matchReason: text('match_reason'),
  alternatives: jsonb('alternatives').$type<string[]>().notNull().default([]),
  status: captureStatus('status').notNull().default('pending'),
  timeEntryId: uuid('time_entry_id').references(() => timeEntries.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  uniqueIndex('capture_items_source_external_idx').on(t.source, t.externalId),
  index('capture_items_status_day_idx').on(t.status, t.workedOn)
])

/** Learned when a draft is put on a different matter than suggested: mail with this address goes to that matter. */
export const captureRules = pgTable('capture_rules', {
  email: text('email').primaryKey(),
  matterId: uuid('matter_id').notNull().references(() => matters.id, { onDelete: 'cascade' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
})

/**
 * What "Start fresh" sets aside so the next copy from Clio can put it back on
 * the same records: a matter's number and Notion page, a contact's ids at
 * Confido and BILL, the payee on a bank rule, a learned time-capture address.
 * Keyed by Clio's id for the matter or contact; a row is removed once used.
 */
export const resetCarryover = pgTable('reset_carryover', {
  kind: text('kind').notNull(),
  clioId: bigint('clio_id', { mode: 'number' }).notNull(),
  data: jsonb('data').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, t => [primaryKey({ columns: [t.kind, t.clioId] })])

/**
 * A past year's profit and loss by month, brought in from Clio Accounting for
 * comparisons only. Never part of the books: no entry, no balance, nothing
 * that a closed period or a reset touches. A line keeps the name it had in the
 * file and, where it lines up, the account it is shown under here.
 */
export const historyPl = pgTable('history_pl', {
  id: uuid('id').primaryKey().defaultRandom(),
  year: integer('year').notNull(),
  month: integer('month').notNull(),
  name: text('name').notNull(),
  /** income | expense */
  kind: text('kind').notNull(),
  accountId: uuid('account_id').references(() => ledgerAccounts.id, { onDelete: 'set null' }),
  amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
  /** The file it came from, as uploaded. */
  source: text('source').notNull().default(''),
  importedBy: uuid('imported_by').references(() => users.id),
  importedAt: timestamp('imported_at', { withTimezone: true }).notNull().defaultNow()
}, t => [uniqueIndex('history_pl_line_uq').on(t.year, t.month, t.kind, t.name)])
