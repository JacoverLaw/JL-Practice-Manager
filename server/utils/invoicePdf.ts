import PDFDocument from 'pdfkit'
import QRCode from 'qrcode'
import type { InvoiceSettings } from '#shared/invoiceSettings'
import { formatCents } from '#shared/practice'
import { formatHours } from '#shared/time'

export interface PdfFonts { regular: Buffer, bold: Buffer }
export interface PdfLogo { mime: string, data: Buffer }

export interface PdfInvoice {
  number: string | null
  status: 'draft' | 'issued' | 'paid' | 'void'
  issuedOn: string | null
  dueOn: string | null
  notes: string | null
  discountCents: number
  discountNote: string | null
  subtotalCents: number
  totalCents: number
  /** Written off or credited after issue; already taken out of totalCents. */
  creditedCents?: number
  paidCents: number
  matterNumber: string
  matterTitle: string
  clientName: string
  clientAddress: string | null
  lines: { kind: 'time' | 'expense' | 'flat_fee' | 'adjustment', date: string | null, description: string, minutes: number | null, rateCents: number | null, amountCents: number }[]
  payments: { receivedOn: string, amountCents: number }[]
  /** Where the client can pay online, while a link is open. */
  payUrl?: string | null
}

const PAGE = { w: 612, h: 792, m: 54 }
const WIDTH = PAGE.w - PAGE.m * 2
const INK = '#111827'
const GREY = '#6b7280'
const RULE = '#d1d5db'
const FOOTER_SPACE = 26

const longDay = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' })
const shortDay = new Intl.DateTimeFormat('en-US', { month: 'numeric', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const at = (d: string | null, f = longDay) => d ? f.format(new Date(`${d}T00:00:00Z`)) : ''

/** What the "Matter" line beside the dates says, or null to leave it off. */
export function matterLine(inv: Pick<PdfInvoice, 'matterNumber' | 'matterTitle'>, layout: Pick<InvoiceSettings['layout'], 'showMatterNumber' | 'matterShows'>): string | null {
  if (!layout.showMatterNumber) return null
  const value = layout.matterShows === 'name' ? inv.matterTitle : inv.matterNumber
  return value?.trim() || null
}

/** The file name a client sees on the attachment. */
export function invoiceFileName(inv: { number: string | null }, firmName: string) {
  const firm = firmName.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'Invoice'
  return inv.number ? `${firm}-Invoice-${inv.number}.pdf` : `${firm}-Draft-invoice.pdf`
}

/**
 * Draws the invoice as a PDF, following the firm's invoice settings.
 * Pure: everything it needs is passed in, so it runs the same in tests.
 */
export function renderInvoicePdf(inv: PdfInvoice, settings: InvoiceSettings, fonts: PdfFonts, logo?: PdfLogo | null): Promise<Buffer> {
  const { firm, layout, text } = settings
  const accent = layout.accentColor
  const title = (inv.status === 'draft' ? `Draft ${text.title}` : text.title) || 'Invoice'

  const doc = new PDFDocument({
    size: 'LETTER',
    margins: { top: PAGE.m, left: PAGE.m, right: PAGE.m, bottom: PAGE.m + FOOTER_SPACE },
    bufferPages: true,
    // No built-in font: the two embedded ones cover everything, and nothing is read from disk.
    font: '',
    info: { Title: inv.number ? `${title} ${inv.number}` : title, Author: firm.name }
  } as PDFKit.PDFDocumentOptions)
  const chunks: Buffer[] = []
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', c => chunks.push(c))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
  })
  doc.registerFont('regular', fonts.regular)
  doc.registerFont('bold', fonts.bold)

  const bottom = PAGE.h - PAGE.m - FOOTER_SPACE
  let y = PAGE.m
  const left = PAGE.m
  const right = PAGE.w - PAGE.m

  type Style = { size?: number, bold?: boolean, color?: string, align?: 'left' | 'right' | 'center', gap?: number }
  const set = (s: Style) => doc.font(s.bold ? 'bold' : 'regular').fontSize(s.size ?? 9.5).fillColor(s.color ?? INK)
  const heightOf = (str: string, width: number, s: Style = {}) => {
    set(s)
    return doc.heightOfString(str, { width, lineGap: s.gap ?? 1.5 })
  }
  /** Writes text at a fixed spot and returns the y just below it. Never breaks the page by itself. */
  const put = (str: string, x: number, top: number, width: number, s: Style = {}) => {
    if (!str) return top
    set(s)
    const h = doc.heightOfString(str, { width, lineGap: s.gap ?? 1.5 })
    doc.text(str, x, top, { width, align: s.align ?? 'left', lineGap: s.gap ?? 1.5, height: h + 2 })
    return top + h
  }
  const rule = (top: number, color = RULE, weight = 0.5, x1 = left, x2 = right) => {
    doc.moveTo(x1, top).lineTo(x2, top).lineWidth(weight).strokeColor(color).stroke()
  }
  /** Starts a new page when `needed` points would not fit. Returns true when it did. */
  const ensure = (needed: number) => {
    if (y + needed <= bottom) return false
    doc.addPage()
    y = PAGE.m
    return true
  }
  /** A paragraph that may run over several pages. */
  const paragraph = (str: string, s: Style = {}) => {
    for (const part of str.split(/\n{2,}/)) {
      const h = heightOf(part, WIDTH, s)
      // Short blocks stay whole; a very long one is allowed to flow across pages.
      if (h < bottom - PAGE.m) {
        ensure(h)
        y = put(part, left, y, WIDTH, s) + 6
      }
      else {
        set(s)
        doc.text(part, left, y, { width: WIDTH, lineGap: s.gap ?? 1.5 })
        y = doc.y + 6
      }
    }
  }

  // ── Header: firm on one side, the word "Invoice" on the other ────────────
  const drawFirm = (x: number, top: number, width: number, align: 'left' | 'right' | 'center') => {
    let t = top
    if (logo && layout.showLogo) {
      try {
        const img = (doc as any).openImage(logo.data) as { width: number, height: number }
        const maxH = { small: 34, medium: 52, large: 76 }[layout.logoSize]
        const scale = Math.min(maxH / img.height, Math.min(width, 260) / img.width)
        const w = img.width * scale
        const h = img.height * scale
        const ix = align === 'left' ? x : align === 'right' ? x + width - w : x + (width - w) / 2
        doc.image(img as any, ix, t, { width: w, height: h })
        t += h + 8
      }
      catch {
        // An unreadable logo must never stop an invoice from being produced.
      }
    }
    if (layout.showFirmName || !(logo && layout.showLogo)) t = put(firm.name, x, t, width, { size: 15, bold: true, align }) + 2
    const small: Style = { size: 9, color: GREY, align }
    if (firm.address) t = put(firm.address, x, t, width, small)
    const contact = [firm.phone, firm.email].filter(Boolean).join('  ·  ')
    if (contact) t = put(contact, x, t, width, small)
    if (firm.website) t = put(firm.website, x, t, width, small)
    if (firm.extra) t = put(firm.extra, x, t, width, small)
    return t
  }
  const drawTitle = (x: number, top: number, width: number, align: 'left' | 'right' | 'center') => {
    let t = put(title.toUpperCase(), x, top, width, { size: 19, bold: true, color: accent, align }) + 1
    if (inv.number) t = put(`No. ${inv.number}`, x, t, width, { size: 11, align })
    if (inv.status === 'void') t = put('VOID', x, t + 2, width, { size: 12, bold: true, color: '#b91c1c', align })
    if (inv.status === 'paid') t = put('PAID', x, t + 2, width, { size: 11, bold: true, color: '#15803d', align })
    return t
  }
  if (layout.header === 'center') {
    y = drawFirm(left, y, WIDTH, 'center') + 14
    y = drawTitle(left, y, WIDTH, 'center')
  }
  else {
    const firmW = WIDTH * 0.6
    const titleW = WIDTH - firmW - 12
    const firmLeft = layout.header === 'left'
    const a = drawFirm(firmLeft ? left : right - firmW, y, firmW, firmLeft ? 'left' : 'right')
    const b = drawTitle(firmLeft ? right - titleW : left, y, titleW, firmLeft ? 'right' : 'left')
    y = Math.max(a, b)
  }
  y += 12
  rule(y, accent, 1.2)
  y += 16

  // ── Bill to, and the dates ───────────────────────────────────────────────
  const metaW = 210
  const billW = WIDTH - metaW - 20
  let by = put('BILL TO', left, y, billW, { size: 7.5, color: GREY, bold: true }) + 3
  by = put(inv.clientName, left, by, billW, { size: 10.5, bold: true }) + 1
  if (inv.clientAddress) by = put(inv.clientAddress, left, by, billW)

  const meta: [string, string][] = []
  if (inv.issuedOn) meta.push(['Date', at(inv.issuedOn)])
  if (inv.dueOn) meta.push(['Due', at(inv.dueOn)])
  const matterValue = matterLine(inv, layout)
  if (matterValue) meta.push(['Matter', matterValue])
  let my = y
  for (const [label, value] of meta) {
    put(label, right - metaW, my, 60, { color: GREY })
    my = put(value, right - metaW + 60, my, metaW - 60, { align: 'right' }) + 3
  }
  y = Math.max(by, my) + 16

  // The "Re:" line would only repeat the name when the Matter line already shows it.
  if (layout.showMatterTitle && inv.matterTitle && matterValue !== inv.matterTitle) {
    y = put(`Re: ${inv.matterTitle}`, left, y, WIDTH, { size: 10.5, bold: true }) + 10
  }
  if (text.intro) {
    paragraph(text.intro)
    y += 4
  }

  // ── The lines, a section for each kind ───────────────────────────────────
  const COL = { date: 62, hours: 44, rate: 62, amount: 78 }
  const sum = (ls: { amountCents: number }[]) => ls.reduce((n, l) => n + l.amountCents, 0)
  const sections = ([
    { kind: 'flat_fee', heading: text.feesHeading, detail: 'itemized', dates: false },
    { kind: 'time', heading: text.timeHeading, detail: layout.timeDetail, dates: layout.showDates },
    { kind: 'expense', heading: text.expensesHeading, detail: layout.expenseDetail, dates: layout.showDates },
    { kind: 'adjustment', heading: text.adjustmentsHeading, detail: 'itemized', dates: false }
  ] as const).map(s => ({ ...s, lines: inv.lines.filter(l => l.kind === s.kind) })).filter(s => s.lines.length)

  for (const s of sections) {
    const isTime = s.kind === 'time'
    const hours = isTime && layout.showHours
    const rate = isTime && layout.showRate && s.detail === 'itemized'
    const dates = s.dates && s.detail === 'itemized'
    const xAmount = right - COL.amount
    const xRate = xAmount - (rate ? COL.rate : 0)
    const xHours = xRate - (hours ? COL.hours : 0)
    const xDesc = left + (dates ? COL.date : 0)
    const descW = xHours - xDesc - 10

    const head = (continued = false) => {
      const top = y
      if (dates) put('Date', left, top, COL.date, { bold: true })
      put(continued ? `${s.heading} (continued)` : s.heading, xDesc, top, descW, { bold: true })
      if (hours) put('Hours', xHours, top, COL.hours, { bold: true, align: 'right' })
      if (rate) put('Rate', xRate, top, COL.rate, { bold: true, align: 'right' })
      y = put('Amount', xAmount, top, COL.amount, { bold: true, align: 'right' }) + 4
      rule(y, accent, 0.8)
      y += 5
    }
    const row = (cells: { date?: string, desc: string, hours?: string, rate?: string, amount: string }, style: Style = {}) => {
      const h = Math.max(heightOf(cells.desc || ' ', descW, style), heightOf('0', 50, style))
      if (ensure(h + 9)) head(true)
      const top = y
      if (dates && cells.date) put(cells.date, left, top, COL.date, style)
      put(cells.desc, xDesc, top, descW, style)
      if (hours && cells.hours) put(cells.hours, xHours, top, COL.hours, { ...style, align: 'right' })
      if (rate && cells.rate) put(cells.rate, xRate, top, COL.rate, { ...style, align: 'right' })
      put(cells.amount, xAmount, top, COL.amount, { ...style, align: 'right' })
      y = top + h + 4
    }

    ensure(60)
    head()
    const minutes = s.lines.reduce((n, l) => n + (l.minutes ?? 0), 0)
    if (s.detail === 'summary') {
      const dated = s.lines.map(l => l.date).filter(Boolean).sort() as string[]
      const span = dated.length ? (dated[0] === dated.at(-1) ? ` on ${at(dated[0]!)}` : `, ${at(dated[0]!)} through ${at(dated.at(-1)!)}`) : ''
      row({ desc: `${s.heading}${span}`, hours: minutes ? formatHours(minutes) : '', amount: formatCents(sum(s.lines)) })
      rule(y, RULE)
      y += 5
    }
    else {
      for (const l of s.lines) {
        row({
          date: at(l.date, shortDay),
          desc: l.description || (isTime ? 'Professional services' : s.heading),
          hours: l.minutes ? formatHours(l.minutes) : '',
          rate: l.rateCents != null ? formatCents(l.rateCents) : '',
          amount: formatCents(l.amountCents)
        })
        rule(y, RULE)
        y += 5
      }
      if (layout.showSectionTotals && (sections.length > 1 || s.lines.length > 1)) {
        row({ desc: `${s.heading} total`, hours: minutes ? formatHours(minutes) : '', amount: formatCents(sum(s.lines)) }, { color: GREY })
      }
    }
    y += 12
  }

  // ── Totals ───────────────────────────────────────────────────────────────
  const totals: { label: string, value: string, strong?: boolean }[] = []
  if (inv.discountCents) {
    totals.push({ label: 'Subtotal', value: formatCents(inv.subtotalCents) })
    totals.push({ label: inv.discountNote || 'Discount', value: `-${formatCents(inv.discountCents)}` })
  }
  // A write-off after issue shows under the amount billed, so the client sees both.
  const credited = inv.creditedCents ?? 0
  totals.push({ label: 'Total', value: formatCents(inv.totalCents + credited), strong: true })
  if (credited) totals.push({ label: 'Credit', value: `-${formatCents(credited)}` })
  if (inv.paidCents) {
    if (layout.showPaymentDetail && inv.payments.length) {
      for (const p of inv.payments) totals.push({ label: `Payment received ${at(p.receivedOn, shortDay)}`, value: `-${formatCents(p.amountCents)}` })
    }
    else {
      totals.push({ label: 'Payments received', value: `-${formatCents(inv.paidCents)}` })
    }
  }
  const boxW = 250
  const boxX = right - boxW
  ensure(totals.length * 16 + 40)
  for (const t of totals) {
    const h = heightOf(t.label, boxW - 90, { bold: t.strong })
    put(t.label, boxX, y, boxW - 90, { bold: t.strong })
    put(t.value, right - 90, y, 90, { bold: t.strong, align: 'right' })
    y += h + 4
  }
  y += 2
  rule(y, accent, 1.2, boxX, right)
  y += 7
  put('Balance due', boxX, y, boxW - 110, { size: 12, bold: true, color: accent })
  y = put(formatCents(inv.status === 'void' ? 0 : inv.totalCents - inv.paidCents), right - 110, y, 110, { size: 12, bold: true, color: accent, align: 'right' }) + 22

  // ── Words under the totals ───────────────────────────────────────────────
  if (inv.notes) paragraph(inv.notes)
  const payOnline = inv.payUrl && (inv.status === 'issued' || inv.status === 'draft') ? inv.payUrl : null
  if (text.paymentInstructions || payOnline) {
    ensure(payOnline ? 110 : 40)
    y = put('PAYMENT', left, y + 4, WIDTH, { size: 7.5, color: GREY, bold: true }) + 3
  }
  if (payOnline) {
    // A scannable code beside the address, drawn as squares so it stays sharp at any size.
    const qr = QRCode.create(payOnline, { errorCorrectionLevel: 'M' })
    const n = qr.modules.size
    const side = 72
    const cell = side / n
    const top = y + 2
    doc.save().fillColor(INK)
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) if (qr.modules.get(r, c)) doc.rect(left + c * cell, top + r * cell, cell, cell)
    }
    doc.fill().restore()
    const tx = left + side + 14
    let ty = put('Pay online by card or bank transfer', tx, top + 4, WIDTH - side - 14, { bold: true })
    ty = put('Scan the code with your phone, or click the button.', tx, ty + 2, WIDTH - side - 14, { color: GREY })
    // A button that opens the payment page from the PDF; the address itself stays out of sight.
    const label = 'Pay invoice online'
    set({ bold: true, size: 10.5 })
    const bw = doc.widthOfString(label) + 32
    const bh = 26
    const by = ty + 8
    doc.save().roundedRect(tx, by, bw, bh, 5).fill(accent).restore()
    doc.font('bold').fontSize(10.5).fillColor('#ffffff')
      .text(label, tx, by + (bh - doc.currentLineHeight()) / 2 + 1, { width: bw, align: 'center', lineBreak: false })
    doc.link(tx, by, bw, bh, payOnline)
    doc.y = by + bh
    y = Math.max(top + side, doc.y) + 10
  }
  if (text.paymentInstructions) paragraph(text.paymentInstructions)
  if (text.closing) {
    y += 4
    paragraph(text.closing)
  }

  // ── Foot of every page ───────────────────────────────────────────────────
  const range = doc.bufferedPageRange()
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i)
    // Writing below the bottom margin would otherwise start a new page.
    doc.page.margins.bottom = 0
    const fy = PAGE.h - PAGE.m - 8
    const pageLabel = layout.showPageNumbers && range.count > 1 ? `Page ${i + 1} of ${range.count}` : ''
    if (text.footer) put(text.footer.replace(/\n+/g, '  ·  '), left, fy, WIDTH - (pageLabel ? 90 : 0), { size: 7.5, color: GREY, align: pageLabel ? 'left' : 'center' })
    if (pageLabel) put(pageLabel, right - 90, fy, 90, { size: 7.5, color: GREY, align: 'right' })
  }
  doc.end()
  return done
}

/** A made-up invoice for the preview on the settings screen. */
export const SAMPLE_INVOICE: PdfInvoice = {
  number: '1042',
  status: 'issued',
  issuedOn: '2026-12-01',
  dueOn: '2026-12-31',
  notes: null,
  discountCents: 10000,
  discountNote: 'Courtesy discount',
  subtotalCents: 187250,
  totalCents: 177250,
  paidCents: 50000,
  matterNumber: '42',
  matterTitle: 'EXAMPLE word mark, Classes 9 and 42',
  clientName: 'Example Client, Inc.',
  clientAddress: '100 Sample Street, Suite 400\nChicago, IL 60601',
  lines: [
    { kind: 'time', date: '2026-11-04', description: 'Review search report and advise on registrability of the mark.', minutes: 72, rateCents: 45000, amountCents: 54000 },
    { kind: 'time', date: '2026-11-12', description: 'Draft and file application in two classes; correspondence with client regarding specimens.', minutes: 108, rateCents: 45000, amountCents: 81000 },
    { kind: 'time', date: '2026-11-20', description: 'Telephone conference with client regarding examiner inquiry.', minutes: 18, rateCents: 45000, amountCents: 13500 },
    { kind: 'expense', date: '2026-11-12', description: 'USPTO filing fee, Class 9', minutes: null, rateCents: null, amountCents: 35000 },
    { kind: 'expense', date: '2026-11-12', description: 'Courier', minutes: null, rateCents: null, amountCents: 3750 }
  ],
  payments: [{ receivedOn: '2026-12-10', amountCents: 50000 }]
}
