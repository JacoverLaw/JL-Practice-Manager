import { z } from 'zod'

const line = (max: number) => z.string().trim().max(max)
const block = (max: number) => z.string().max(max).transform(s => s.replace(/\r\n/g, '\n').trim())

/** Who the invoice is from. Printed in the header. */
const Firm = z.object({
  name: line(120).default('Jacover Law'),
  address: block(400).default(''),
  phone: line(60).default(''),
  email: line(120).default(''),
  website: line(120).default(''),
  /** A free line under the contact details, e.g. a tax ID. */
  extra: line(120).default('')
})

const Layout = z.object({
  font: z.enum(['sans', 'serif']).default('sans'),
  /** Colour of the title, rules and balance line. */
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #c2410c').default('#1f2937'),
  /** Where the firm's name and logo sit; the word "Invoice" goes on the other side. */
  header: z.enum(['left', 'right', 'center']).default('left'),
  showLogo: z.boolean().default(true),
  logoSize: z.enum(['small', 'medium', 'large']).default('medium'),
  /** Turn off when the logo already spells out the firm's name. */
  showFirmName: z.boolean().default(true),
  /** Itemized lists every entry; summary prints one line for the section. */
  timeDetail: z.enum(['itemized', 'summary']).default('itemized'),
  expenseDetail: z.enum(['itemized', 'summary']).default('itemized'),
  showDates: z.boolean().default(true),
  showHours: z.boolean().default(true),
  showRate: z.boolean().default(true),
  showSectionTotals: z.boolean().default(true),
  showMatterNumber: z.boolean().default(true),
  /** What the "Matter" line beside the dates shows: the matter's number or its name. */
  matterShows: z.enum(['number', 'name']).default('number'),
  showMatterTitle: z.boolean().default(true),
  /** Lists each payment received with its date, rather than one total. */
  showPaymentDetail: z.boolean().default(false),
  showPageNumbers: z.boolean().default(true)
})

const Text = z.object({
  title: line(40).default('Invoice'),
  feesHeading: line(60).default('Fees'),
  timeHeading: line(60).default('Professional services'),
  expensesHeading: line(60).default('Expenses'),
  adjustmentsHeading: line(60).default('Adjustments'),
  /** Printed above the lines. */
  intro: block(1500).default(''),
  /** How to pay: printed under the totals. */
  paymentInstructions: block(1500).default(''),
  /** Printed after the payment instructions on every invoice. */
  closing: block(1500).default('Thank you for your business.'),
  /** Small print at the foot of every page. */
  footer: block(300).default('')
})

/** What LEDES e-billing files say about the firm and the people whose time is billed. */
const Ledes = z.object({
  /** The firm's federal tax ID. */
  firmId: line(20).default(''),
  /** Only people set up by hand; anyone else gets their initials. */
  timekeepers: z.array(z.object({
    userId: z.string().uuid(),
    id: line(20),
    lastName: line(30),
    firstName: line(30),
    classification: line(10)
  })).max(50).default([])
})

export const InvoiceSettings = z.object({
  firm: Firm.prefault({}),
  layout: Layout.prefault({}),
  text: Text.prefault({}),
  ledes: Ledes.prefault({}),
  /** Days from the invoice date to the due date on a new invoice. */
  termsDays: z.number().int().min(0).max(365).default(30)
})
export type InvoiceSettings = z.infer<typeof InvoiceSettings>

export const defaultInvoiceSettings = (): InvoiceSettings => InvoiceSettings.parse({})

export const LOGO_TYPES = ['image/png', 'image/jpeg'] as const
/** Largest logo file accepted, in bytes. */
export const LOGO_MAX_BYTES = 600_000

/** Sending details. The password is kept separately, encrypted, and never returned. */
export const EmailSettings = z.object({
  host: line(200).default(''),
  port: z.number().int().min(1).max(65535).default(587),
  /** starttls: port 587. tls: port 465. none: only for a mail server on this machine. */
  security: z.enum(['starttls', 'tls', 'none']).default('starttls'),
  username: line(200).default(''),
  fromName: line(120).default(''),
  fromAddress: z.union([z.literal(''), z.string().trim().email('Enter a full email address')]).default(''),
  replyTo: z.union([z.literal(''), z.string().trim().email('Enter a full email address')]).default(''),
  /** Send yourself a hidden copy of every message. */
  bccSelf: z.boolean().default(true)
})
export type EmailSettings = z.infer<typeof EmailSettings>

export const EMAIL_KINDS = [
  { value: 'invoice', label: 'New invoice', hint: 'Sent with a new invoice attached.' },
  { value: 'reminder', label: 'Reminder', hint: 'Sent when an invoice is unpaid, with the invoice attached again.' },
  { value: 'receipt', label: 'Payment receipt', hint: 'Sent after a payment, with the invoice showing what was paid.' }
] as const
export type EmailKind = typeof EMAIL_KINDS[number]['value']
const Kind = z.enum(['invoice', 'reminder', 'receipt'])

/** Kinds a template can be: the per-invoice ones plus the combined reminder. */
export const TEMPLATE_KINDS = [
  ...EMAIL_KINDS,
  { value: 'statement', label: 'Combined reminder', hint: 'One message to a client listing all of their unpaid invoices, with each one attached.' }
] as const
export type TemplateKind = typeof TEMPLATE_KINDS[number]['value']

export const EmailTemplateInput = z.object({
  kind: z.enum(['invoice', 'reminder', 'receipt', 'statement']),
  name: z.string().trim().min(1, 'Give the template a name').max(80),
  subject: z.string().trim().min(1, 'Enter a subject').max(200),
  body: z.string().min(1, 'Write the message').max(10_000).transform(s => s.replace(/\r\n/g, '\n').trim()),
  /** The template picked first for its kind. */
  isDefault: z.boolean().default(false)
})
export type EmailTemplateInput = z.infer<typeof EmailTemplateInput>

/** Placeholders a template may use, with what each becomes. */
export const MERGE_FIELDS = [
  { key: 'client_name', label: 'Client name' },
  { key: 'first_name', label: 'First name (the client name for a company)' },
  { key: 'invoice_number', label: 'Invoice number' },
  { key: 'invoice_date', label: 'Invoice date' },
  { key: 'due_date', label: 'Due date' },
  { key: 'total', label: 'Invoice total' },
  { key: 'amount_paid', label: 'Amount paid so far' },
  { key: 'balance_due', label: 'Balance due' },
  { key: 'days_overdue', label: 'Days past the due date' },
  { key: 'invoice_list', label: 'Each unpaid invoice on its own line (combined reminders)' },
  { key: 'invoice_count', label: 'Number of unpaid invoices (combined reminders)' },
  { key: 'total_due', label: 'Total owed across the invoices (combined reminders)' },
  { key: 'matter_title', label: 'Matter title' },
  { key: 'matter_number', label: 'Matter number' },
  { key: 'last_payment_amount', label: 'Latest payment amount' },
  { key: 'last_payment_date', label: 'Latest payment date' },
  { key: 'payment_instructions', label: 'Payment instructions from Invoice settings' },
  { key: 'pay_link', label: 'Link to pay online (Confido); added under the payment instructions when not used' },
  { key: 'firm_name', label: 'Firm name' },
  { key: 'firm_phone', label: 'Firm phone' }
] as const
export type MergeKey = typeof MERGE_FIELDS[number]['key']
export type MergeValues = Record<MergeKey, string>

const FIELD = /\{\{\s*([a-zA-Z_]+)\s*\}\}/g

/** Fills {{placeholders}}. Unknown ones are left as typed so they are noticed. */
export function fillTemplate(text: string, values: Partial<MergeValues>): string {
  return text.replace(FIELD, (all, key: string) => {
    const v = (values as Record<string, string | undefined>)[key.toLowerCase()]
    return v === undefined ? all : v
  })
    // A placeholder that came out empty should not leave a hole of blank lines.
    .replace(/\n{3,}/g, '\n\n').trim()
}

/** Placeholders in the text that are not ones the app knows. */
export function unknownFields(text: string): string[] {
  const known = new Set<string>(MERGE_FIELDS.map(f => f.key))
  const out = new Set<string>()
  for (const m of text.matchAll(FIELD)) if (!known.has(m[1]!.toLowerCase())) out.add(m[1]!)
  return [...out]
}

export const DEFAULT_TEMPLATES: EmailTemplateInput[] = [
  {
    kind: 'invoice', name: 'New invoice', isDefault: true,
    subject: 'Invoice {{invoice_number}} from {{firm_name}}',
    body: `Hello {{first_name}},

Attached is invoice {{invoice_number}} for {{matter_title}}. The amount due is {{balance_due}}, payable by {{due_date}}.

{{payment_instructions}}

Please let me know if you have any questions.

Thank you,
{{firm_name}}`
  },
  {
    kind: 'reminder', name: 'Friendly reminder', isDefault: true,
    subject: 'Reminder: invoice {{invoice_number}} from {{firm_name}}',
    body: `Hello {{first_name}},

This is a friendly reminder that invoice {{invoice_number}} for {{matter_title}}, dated {{invoice_date}}, has a balance of {{balance_due}} that was due on {{due_date}}. A copy is attached for convenience.

{{payment_instructions}}

If payment is already on its way, thank you, and please disregard this note.

{{firm_name}}`
  },
  {
    kind: 'reminder', name: 'Past due notice', isDefault: false,
    subject: 'Past due: invoice {{invoice_number}} from {{firm_name}}',
    body: `Hello {{first_name}},

Invoice {{invoice_number}} for {{matter_title}} is now {{days_overdue}} days past due, with a balance of {{balance_due}}. A copy is attached.

{{payment_instructions}}

Please arrange payment, or call {{firm_phone}} if there is anything to discuss.

{{firm_name}}`
  },
  {
    kind: 'receipt', name: 'Payment received', isDefault: true,
    subject: 'Payment received for invoice {{invoice_number}}',
    body: `Hello {{first_name}},

Thank you. We received your payment of {{last_payment_amount}} on {{last_payment_date}} for invoice {{invoice_number}} ({{matter_title}}). The remaining balance is {{balance_due}}.

The invoice showing the payment is attached for your records.

{{firm_name}}`
  }
]

/** Added on its own so installs that already have the first set still get it. */
export const STATEMENT_TEMPLATE: EmailTemplateInput = {
  kind: 'statement', name: 'Unpaid invoices', isDefault: true,
  subject: 'Reminder: unpaid invoices from {{firm_name}}',
  body: `Hello {{first_name}},

This is a friendly reminder that the following invoices have a balance due:

{{invoice_list}}

Total due: {{total_due}}

Copies are attached for convenience.

{{payment_instructions}}

If payment is already on its way, thank you, and please disregard this note.

{{firm_name}}`
}

const EMAIL = z.string().trim().email()
/** Splits "a@x.com, b@y.com; c@z.com" into addresses; null when any part is not an address. */
export function parseAddresses(input: string): string[] | null {
  const parts = input.split(/[,;\s]+/).map(s => s.trim()).filter(Boolean)
  const out: string[] = []
  for (const p of parts) {
    const r = EMAIL.safeParse(p)
    if (!r.success) return null
    if (!out.includes(r.data.toLowerCase())) out.push(r.data.toLowerCase())
  }
  return out
}

export const SendEmailInput = z.object({
  kind: Kind,
  templateId: z.string().uuid().nullish(),
  to: z.string().trim().min(1, 'Enter who to send it to').max(500),
  cc: z.string().trim().max(500).default(''),
  subject: z.string().trim().min(1, 'Enter a subject').max(200),
  body: z.string().trim().min(1, 'Write the message').max(10_000),
  attachPdf: z.boolean().default(true),
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
})

export const BulkEmailInput = z.object({
  kind: Kind,
  templateId: z.string().uuid(),
  invoiceIds: z.array(z.string().uuid()).min(1).max(100),
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
})

export const CombinedReminderInput = z.object({
  templateId: z.string().uuid(),
  invoiceIds: z.array(z.string().uuid()).min(1).max(200),
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
})

/** One person on a client's or matter's list of invoice recipients: a contact, or a typed address. */
export const RecipientInput = z.object({
  contactId: z.string().uuid().optional(),
  email: EMAIL.optional(),
  cc: z.boolean().default(false)
}).refine(r => !!r.contactId !== !!r.email, 'Choose a contact or type an address')
export type RecipientInput = z.infer<typeof RecipientInput>

export const RecipientListInput = z.object({
  clientId: z.string().uuid().optional(),
  matterId: z.string().uuid().optional(),
  recipients: z.array(RecipientInput).max(20, 'Twenty people at most')
}).refine(r => !!r.clientId !== !!r.matterId, 'Say whose list this is')
