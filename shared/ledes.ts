import { z } from 'zod'

/**
 * LEDES e-billing files: the plain-text invoice formats that corporate legal
 * departments' billing portals take. Two are written here, 1998B (24 fields)
 * and 1998BI V2 (the same plus 28 more, for international billing). Both are
 * ASCII, one line per invoice line, fields split by "|", lines ended by "[]".
 */
export const LEDES_FORMATS = [
  { value: '1998B', label: 'LEDES 1998B', hint: 'What most US clients ask for.' },
  { value: '1998BI', label: 'LEDES 1998BI', hint: 'The international version, with addresses, currency and tax fields.' }
] as const
export type LedesFormat = typeof LEDES_FORMATS[number]['value']

const FIELDS_B = [
  'INVOICE_DATE', 'INVOICE_NUMBER', 'CLIENT_ID', 'LAW_FIRM_MATTER_ID', 'INVOICE_TOTAL', 'BILLING_START_DATE', 'BILLING_END_DATE',
  'INVOICE_DESCRIPTION', 'LINE_ITEM_NUMBER', 'EXP/FEE/INV_ADJ_TYPE', 'LINE_ITEM_NUMBER_OF_UNITS', 'LINE_ITEM_ADJUSTMENT_AMOUNT',
  'LINE_ITEM_TOTAL', 'LINE_ITEM_DATE', 'LINE_ITEM_TASK_CODE', 'LINE_ITEM_EXPENSE_CODE', 'LINE_ITEM_ACTIVITY_CODE', 'TIMEKEEPER_ID',
  'LINE_ITEM_DESCRIPTION', 'LAW_FIRM_ID', 'LINE_ITEM_UNIT_COST', 'TIMEKEEPER_NAME', 'TIMEKEEPER_CLASSIFICATION', 'CLIENT_MATTER_ID'
] as const
const FIELDS_BI = [
  ...FIELDS_B,
  'PO_NUMBER', 'CLIENT_TAX_ID', 'MATTER_NAME', 'INVOICE_TAX_TOTAL', 'INVOICE_NET_TOTAL', 'INVOICE_CURRENCY', 'TIMEKEEPER_LAST_NAME',
  'TIMEKEEPER_FIRST_NAME', 'ACCOUNT_TYPE', 'LAW_FIRM_NAME', 'LAW_FIRM_ADDRESS_1', 'LAW_FIRM_ADDRESS_2', 'LAW_FIRM_CITY',
  'LAW_FIRM_STATEorREGION', 'LAW_FIRM_POSTCODE', 'LAW_FIRM_COUNTRY', 'CLIENT_NAME', 'CLIENT_ADDRESS_1', 'CLIENT_ADDRESS_2', 'CLIENT_CITY',
  'CLIENT_STATEorREGION', 'CLIENT_POSTCODE', 'CLIENT_COUNTRY', 'LINE_ITEM_TAX_RATE', 'LINE_ITEM_TAX_TOTAL', 'LINE_ITEM_TAX_TYPE',
  'INVOICE_REPORTED_TAX_TOTAL', 'INVOICE_TAX_CURRENCY'
] as const
type Field = typeof FIELDS_BI[number]

export const LEDES_LAYOUT: Record<LedesFormat, { header: string, fields: readonly Field[] }> = {
  '1998B': { header: 'LEDES1998B', fields: FIELDS_B },
  '1998BI': { header: 'LEDES98BI V2', fields: FIELDS_BI }
}

const id = (max: number) => z.string().trim().max(max)
const code = id(20).nullable().transform(v => v || null)

/** How one client wants its files. Kept on the client, so it is asked once. */
export const LedesClient = z.object({
  format: z.enum(['1998B', '1998BI']).default('1998B'),
  /** The firm's code for the client. */
  clientId: id(20).default(''),
  /** 1998BI only. */
  clientTaxId: id(20).default(''),
  /** How a flat fee is written: an invoice-level fee (IF), or a fee line of one unit (F). Portals differ. */
  flatFeeAs: z.enum(['IF', 'F']).default('IF')
})
export type LedesClient = z.infer<typeof LedesClient>

export const LedesUpdate = z.object({
  client: LedesClient,
  /** The client's own number for the matter; saved as the matter's client reference. */
  clientMatterId: id(100),
  lines: z.array(z.object({ id: z.string().uuid(), taskCode: code, activityCode: code, expenseCode: code })).max(2000)
})
export type LedesUpdate = z.input<typeof LedesUpdate>

export const LedesExport = z.object({ invoiceIds: z.array(z.string().uuid()).min(1).max(100) })

export interface Timekeeper { id: string, lastName: string, firstName: string, classification: string }

export interface LedesLine {
  id: string
  kind: 'time' | 'expense' | 'flat_fee' | 'adjustment'
  date: string | null
  description: string
  minutes: number | null
  rateCents: number | null
  amountCents: number
  taskCode: string | null
  activityCode: string | null
  expenseCode: string | null
  timekeeper: Timekeeper | null
}

export interface LedesInvoice {
  number: string | null
  status: 'draft' | 'issued' | 'paid' | 'void'
  issuedOn: string | null
  /** As billed: before any write-off or payment. */
  billedCents: number
  discountCents: number
  discountNote: string | null
  matterNumber: string
  matterTitle: string
  clientMatterId: string
  clientName: string
  clientAddress: string | null
  client: LedesClient
  firm: { id: string, name: string, address: string }
  lines: LedesLine[]
}

export interface LedesProblem { level: 'error' | 'warning', message: string }

// ── Values ─────────────────────────────────────────────────────────────────

const SWAPS: Record<string, string> = {
  '\u2018': '\'', '\u2019': '\'', '\u201A': '\'', '\u2032': '\'', '\u201C': '"', '\u201D': '"', '\u201E': '"', '\u2033': '"',
  '\u2010': '-', '\u2011': '-', '\u2012': '-', '\u2013': '-', '\u2014': '-', '\u2212': '-', '\u2022': '-', '\u00B7': '-',
  '\u00AE': '(R)', '\u00A9': '(C)', '\u2122': '(TM)', '\u2120': '(SM)', '\u20AC': 'EUR ', '\u00A3': 'GBP ', '\u00A5': 'JPY ',
  '\u00A7': 'Sec. ', '\u00DF': 'ss', '\u00C6': 'AE', '\u00E6': 'ae', '\u00D8': 'O', '\u00F8': 'o', '\u0152': 'OE', '\u0153': 'oe',
  '\u0141': 'L', '\u0142': 'l', '\u00D7': 'x', '\u2044': '/'
}

/** Plain ASCII on one line, without the two marks the format itself uses. Anything with no ASCII form becomes "?". */
export function ledesText(input: string | null | undefined, max = 15000): string {
  const swap = (s: string) => s.replace(/[^\x20-\x7E]/gu, c => SWAPS[c] ?? c)
  // Swapped before splitting accents off, so "\u2122" is "(TM)"; and after, for what splitting leaves, like the bar in "\u00BD".
  return swap(swap(input ?? '').normalize('NFKD').replace(/\p{M}/gu, ''))
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/[^\x20-\x7E]/gu, '?')
    .replace(/\|/g, '/').replace(/\[\]/g, '()')
    .trim().slice(0, max).trim()
}

const money = (cents: number) => (cents / 100).toFixed(2)
const ymd = (d: string) => d.replace(/-/g, '')
const lost = (s: string | null | undefined) => ledesText(s).split('?').length > (s ?? '').split('?').length

/** A US address typed as lines, split into the parts 1998BI asks for. One it cannot read stays in the address lines. */
export function splitAddress(address: string | null | undefined) {
  const lines = (address ?? '').split(/\n/).map(s => s.trim()).filter(Boolean)
  let country = ''
  if (/^(usa|u\.s\.a\.|us|u\.s\.|united states( of america)?)$/i.test(lines.at(-1) ?? '')) {
    lines.pop()
    country = 'USA'
  }
  const m = lines.at(-1)?.match(/^(.*?),?\s+([A-Za-z]{2})\.?\s+(\d{5}(?:-\d{4})?)$/)
  if (m) lines.pop()
  return {
    line1: lines[0] ?? '', line2: lines.slice(1).join(', '),
    city: m?.[1] ?? '', state: m?.[2]?.toUpperCase() ?? '', postcode: m?.[3] ?? '', country: m ? 'USA' : country
  }
}

/** A starting client code from the name: "Halcyon Robotics, Inc." gives "HALCYONROBOT". */
export const suggestClientId = (name: string) => ledesText(name).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12)

/** A timekeeper from a user's name, for one nobody has set up: "Ann Lee" gives the initials "AL" as the ID. */
export function defaultTimekeeper(name: string): Timekeeper {
  const words = name.trim().split(/\s+/).filter(Boolean)
  const lastName = words.pop() ?? ''
  const firstName = words.join(' ')
  return { id: ledesText(`${firstName} ${lastName}`).split(' ').map(w => w[0] ?? '').join('').toUpperCase(), lastName, firstName, classification: 'PT' }
}

// ── The file ───────────────────────────────────────────────────────────────

type Row = Partial<Record<Field, string>>

/** One invoice as LEDES rows, with anything a portal would turn down. Pure, so the screen can check as codes are chosen. */
export function ledesRows(inv: LedesInvoice): { rows: Row[], problems: LedesProblem[] } {
  const problems: LedesProblem[] = []
  const error = (message: string) => problems.push({ level: 'error', message })
  const warn = (message: string) => problems.push({ level: 'warning', message })
  const intl = inv.client.format === '1998BI'

  if (inv.status === 'void') error('This invoice is void.')
  else if (inv.status === 'draft' || !inv.number || !inv.issuedOn) error('Issue the invoice first. The file needs its number and date.')
  if (!inv.firm.id) error('Enter the firm\'s tax ID in Invoice settings, under E-billing.')
  if (!inv.client.clientId) error('Enter a client ID.')
  if (!inv.lines.length) error('This invoice has no lines.')
  if ((inv.number ?? '').length > 20) error('The invoice number is longer than the 20 characters LEDES allows.')
  if (inv.clientMatterId.trim().length > 20) error('The client\'s matter ID is longer than the 20 characters LEDES allows.')
  else if (!inv.clientMatterId.trim()) warn('No client matter ID. Most portals reject a file without the one the client gave you.')

  const issued = inv.issuedOn ?? ''
  const dates = inv.lines.map(l => l.date).filter((d): d is string => !!d).sort()
  const start = dates[0] ?? issued
  const end = dates.at(-1) ?? issued

  const items: Row[] = []
  const count = { noTask: 0, noExpense: 0, noKeeper: 0, noRate: 0, rounded: 0, lost: 0 }
  const adjustment = (description: string, cents: number, date: string): Row => ({
    'EXP/FEE/INV_ADJ_TYPE': 'IF', 'LINE_ITEM_NUMBER_OF_UNITS': '1', 'LINE_ITEM_ADJUSTMENT_AMOUNT': money(cents), 'LINE_ITEM_TOTAL': money(cents),
    'LINE_ITEM_DATE': ymd(date), 'LINE_ITEM_DESCRIPTION': ledesText(description)
  })

  for (const l of inv.lines) {
    const date = l.date ?? end
    if (lost(l.description)) count.lost++
    if (l.kind === 'adjustment' || (l.kind === 'flat_fee' && inv.client.flatFeeAs === 'IF')) {
      items.push(adjustment(l.description || (l.kind === 'flat_fee' ? 'Flat fee' : 'Adjustment'), l.amountCents, date))
      continue
    }
    if (l.kind === 'expense') {
      if (!l.expenseCode) count.noExpense++
      items.push({
        'EXP/FEE/INV_ADJ_TYPE': 'E', 'LINE_ITEM_NUMBER_OF_UNITS': '1', 'LINE_ITEM_ADJUSTMENT_AMOUNT': '0.00', 'LINE_ITEM_UNIT_COST': money(l.amountCents),
        'LINE_ITEM_TOTAL': money(l.amountCents), 'LINE_ITEM_DATE': ymd(date), 'LINE_ITEM_EXPENSE_CODE': ledesText(l.expenseCode, 20),
        'LINE_ITEM_DESCRIPTION': ledesText(l.description || 'Expense')
      })
      continue
    }
    if (!l.taskCode) count.noTask++
    if (!l.timekeeper?.id || !l.timekeeper.lastName) count.noKeeper++
    // Hours go to two decimals. Portals recompute units x rate, so what rounding (or a line discount) leaves goes in the adjustment.
    const hundredths = l.kind === 'time' ? Math.max(1, Math.round((l.minutes ?? 0) * 100 / 60)) : 100
    const rate = l.kind === 'time' ? (l.rateCents || Math.round(l.amountCents * 100 / hundredths)) : l.amountCents
    const adjust = l.amountCents - Math.round(rate * hundredths / 100)
    if (!rate) count.noRate++
    if (adjust > 0) count.rounded++
    const k = l.timekeeper
    items.push({
      'EXP/FEE/INV_ADJ_TYPE': 'F', 'LINE_ITEM_NUMBER_OF_UNITS': l.kind === 'time' ? (hundredths / 100).toFixed(2) : '1',
      'LINE_ITEM_ADJUSTMENT_AMOUNT': money(adjust), 'LINE_ITEM_UNIT_COST': money(rate), 'LINE_ITEM_TOTAL': money(l.amountCents),
      'LINE_ITEM_DATE': ymd(date), 'LINE_ITEM_TASK_CODE': ledesText(l.taskCode, 20), 'LINE_ITEM_ACTIVITY_CODE': ledesText(l.activityCode, 20),
      'LINE_ITEM_DESCRIPTION': ledesText(l.description || 'Professional services'),
      'TIMEKEEPER_ID': ledesText(k?.id, 20), 'TIMEKEEPER_NAME': ledesText(k ? [k.lastName, k.firstName].filter(Boolean).join(', ') : '', 30),
      'TIMEKEEPER_CLASSIFICATION': ledesText(k?.classification, 10),
      'TIMEKEEPER_LAST_NAME': ledesText(k?.lastName, 30), 'TIMEKEEPER_FIRST_NAME': ledesText(k?.firstName, 30)
    })
  }
  if (inv.discountCents) items.push(adjustment(inv.discountNote || 'Discount', -inv.discountCents, end))

  const total = inv.lines.reduce((n, l) => n + l.amountCents, 0) - inv.discountCents
  if (inv.lines.length && total !== inv.billedCents) error(`The lines add up to ${money(total)}, but the invoice total is ${money(inv.billedCents)}. A portal would reject the file.`)

  const lines = (n: number, one: string, many: string) => n === 1 ? `1 ${one}` : `${n} ${many}`
  if (count.noExpense) error(`${lines(count.noExpense, 'expense has', 'expenses have')} no expense code.`)
  if (count.noKeeper) error(`${lines(count.noKeeper, 'fee line has', 'fee lines have')} no timekeeper. Set up timekeepers in Invoice settings, under E-billing.`)
  if (count.noTask) warn(`${lines(count.noTask, 'fee line has', 'fee lines have')} no task code. Leave it so only if the client does not use them.`)
  if (count.noRate) warn(`${lines(count.noRate, 'time line has', 'time lines have')} no hourly rate. Some portals reject a rate of zero.`)
  if (count.rounded) warn(`${lines(count.rounded, 'time line is', 'time lines are')} not an even hundredth of an hour, so a few cents of rounding are shown as an adjustment.`)
  if (count.lost) warn(`${lines(count.lost, 'description has', 'descriptions have')} characters LEDES cannot hold, such as Japanese or Chinese. They come out as "?".`)

  const shared: Row = {
    INVOICE_DATE: ymd(issued), INVOICE_NUMBER: ledesText(inv.number), CLIENT_ID: ledesText(inv.client.clientId, 20),
    LAW_FIRM_MATTER_ID: ledesText(inv.matterNumber, 20), INVOICE_TOTAL: money(total), BILLING_START_DATE: ymd(start), BILLING_END_DATE: ymd(end),
    INVOICE_DESCRIPTION: ledesText(`For services rendered: ${inv.matterTitle}`), LAW_FIRM_ID: ledesText(inv.firm.id, 20),
    CLIENT_MATTER_ID: ledesText(inv.clientMatterId, 20)
  }
  if (intl) {
    const firm = splitAddress(inv.firm.address)
    const client = splitAddress(inv.clientAddress)
    if (inv.clientAddress && !client.postcode) warn('The client\'s address could not be split into city, state and postcode. It is left in the two address lines.')
    Object.assign(shared, {
      CLIENT_TAX_ID: ledesText(inv.client.clientTaxId, 20), MATTER_NAME: ledesText(inv.matterTitle, 255),
      INVOICE_TAX_TOTAL: '0.00', INVOICE_NET_TOTAL: money(total), INVOICE_CURRENCY: 'USD', ACCOUNT_TYPE: 'O',
      LAW_FIRM_NAME: ledesText(inv.firm.name, 60), LAW_FIRM_ADDRESS_1: ledesText(firm.line1, 60), LAW_FIRM_ADDRESS_2: ledesText(firm.line2, 60),
      LAW_FIRM_CITY: ledesText(firm.city, 40), LAW_FIRM_STATEorREGION: ledesText(firm.state, 40), LAW_FIRM_POSTCODE: ledesText(firm.postcode, 20), LAW_FIRM_COUNTRY: firm.country,
      CLIENT_NAME: ledesText(inv.clientName, 60), CLIENT_ADDRESS_1: ledesText(client.line1, 60), CLIENT_ADDRESS_2: ledesText(client.line2, 60),
      CLIENT_CITY: ledesText(client.city, 40), CLIENT_STATEorREGION: ledesText(client.state, 40), CLIENT_POSTCODE: ledesText(client.postcode, 20), CLIENT_COUNTRY: client.country,
      LINE_ITEM_TAX_RATE: '0', LINE_ITEM_TAX_TOTAL: '0.00', INVOICE_TAX_CURRENCY: 'USD'
    } satisfies Row)
  }
  return { rows: items.map((r, i) => ({ ...shared, ...r, LINE_ITEM_NUMBER: String(i + 1) })), problems }
}

/** The whole file, for one or more invoices in the same format. */
export function ledesFile(format: LedesFormat, rows: Row[]): string {
  const { header, fields } = LEDES_LAYOUT[format]
  return [header, fields.join('|'), ...rows.map(r => fields.map(f => r[f] ?? '').join('|'))].map(l => `${l}[]\r\n`).join('')
}

// ── Codes (UTBMS) ──────────────────────────────────────────────────────────

/** Abbreviations portals use for who did the work. The last two are the older spellings. */
export const CLASSIFICATIONS = [
  { value: 'PT', label: 'PT: partner' }, { value: 'AS', label: 'AS: associate' }, { value: 'OC', label: 'OC: of counsel' },
  { value: 'LA', label: 'LA: legal assistant' }, { value: 'OT', label: 'OT: other' },
  { value: 'PARTNR', label: 'PARTNR: partner (older form)' }, { value: 'ASSOC', label: 'ASSOC: associate (older form)' }
]

const table = (s: string) => s.trim().split('\n').map((l) => {
  const [value, ...name] = l.trim().split(' ')
  return { value: value!, label: `${value} ${name.join(' ')}` }
})

/** Trademark codes first, then litigation and counseling. A client's own codes can be typed instead. */
export const TASK_CODES = table(`
TR110 Fact investigation and development
TR120 Analysis/strategy
TR130 Document/file management
TR140 Budgeting
TR199 Other assessment, development or administration
TR220 Registrability investigation
TR230 Clearance investigation
TR240 Opposition investigation
TR250 Publication watches
TR260 Enforcement investigation
TR270 Status investigation
TR299 Other trademark investigation and analysis
TR310 Application preparation and filing, domestic
TR399 Other domestic application preparation and filing
TR410 Affidavits, petitions, extensions, declarations and other filings, domestic
TR420 Preliminary amendment, domestic
TR430 Official communication, domestic
TR440 Quasi-judicial administrative proceedings, domestic
TR499 Other trademark prosecution, domestic
TR510 Application preparation and filing, international
TR599 Other international application preparation and filing
TR610 Affidavits, petitions, extensions, declarations and other filings, international
TR620 Preliminary amendment, international
TR630 Official communication, international
TR640 Quasi-judicial administrative proceedings, international
TR699 Other trademark prosecution, international
TR710 Opinion preparation
TR720 Portfolio analysis and management
TR730 Assignments and security interests
TR740 Licensing
TR750 Domain names, gTLDs
TR760 Domain names, ccTLDs
TR770 Quasi-judicial administrative proceedings, domain names
TR799 Other trademark related tasks
L110 Fact investigation/development
L120 Analysis/strategy
L130 Experts/consultants
L140 Document/file management
L150 Budgeting
L160 Settlement/non-binding ADR
L190 Other case assessment, development and administration
L210 Pleadings
L220 Preliminary injunctions/provisional remedies
L230 Court mandated conferences
L240 Dispositive motions
L250 Other written motions and submissions
L260 Class action certification and notice
L310 Written discovery
L320 Document production
L330 Depositions
L340 Expert discovery
L350 Discovery motions
L390 Other discovery
L410 Fact witnesses
L420 Expert witnesses
L430 Written motions and submissions
L440 Other trial preparation and support
L450 Trial and hearing attendance
L460 Post-trial motions and submissions
L470 Enforcement
L510 Appellate motions and submissions
L520 Appellate briefs
L530 Oral argument
C100 Fact gathering
C200 Researching law
C300 Analysis and advice
C400 Third party communication
`)

export const ACTIVITY_CODES = table(`
A101 Plan and prepare for
A102 Research
A103 Draft/revise
A104 Review/analyze
A105 Communicate (within legal team)
A106 Communicate (with client)
A107 Communicate (opponents/other outside counsel)
A108 Communicate (other external)
A109 Appear for/attend
A110 Manage data/files/documentation
A111 Other
A112 Billable travel time
A113 Communicate (witnesses)
A114 Communicate (experts)
`)

export const EXPENSE_CODES = table(`
E101 Copying
E102 Outside printing
E103 Word processing
E104 Facsimile
E105 Telephone
E106 Online research
E107 Delivery services/messengers
E108 Postage
E109 Local travel
E110 Out-of-town travel
E111 Meals
E112 Court fees
E113 Subpoena fees
E114 Witness fees
E115 Deposition transcripts
E116 Trial transcripts
E117 Trial exhibits
E118 Litigation support vendors
E119 Experts
E120 Private investigators
E121 Arbitrators/mediators
E122 Local counsel
E123 Other professionals
E124 Other
E125 Translation
E126 Drawings
E127 Patent and trademark records
E128 Searching and monitoring
E129 Official fees
E130 Post-issuance patent maintenance and trademark renewal fees
E131 Late fees
`)

const BY_CATEGORY: Record<string, string> = {
  'USPTO filing fee': 'E129',
  'Foreign associate fee': 'E122',
  'Court or TTAB fee': 'E112',
  'Search report': 'E128',
  'Courier and postage': 'E107',
  'Copies and printing': 'E101',
  'Travel': 'E110',
  'Other': 'E124'
}
/** The expense code a category usually takes. Null for a category the app does not know. */
export const suggestExpenseCode = (category: string | null | undefined) => BY_CATEGORY[category ?? ''] ?? null
