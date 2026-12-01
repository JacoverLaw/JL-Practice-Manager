import PDFDocument from 'pdfkit'
import type { PdfFonts } from './invoicePdf'

export interface ReportColumn { label: string, width: number, align?: 'left' | 'right' }
export interface ReportSection {
  heading?: string
  /** Label and value pairs, drawn as a short two-column list. */
  facts?: { label: string, value: string, bold?: boolean, rule?: boolean }[]
  columns?: ReportColumn[]
  rows?: string[][]
  /** Drawn in bold under the rows. */
  total?: string[]
  empty?: string
}
export interface Report {
  firmName: string
  title: string
  subtitle?: string
  sections: ReportSection[]
  footer?: string
}

const PAGE = { w: 612, h: 792, m: 54 }
const WIDTH = PAGE.w - PAGE.m * 2
const INK = '#111827'
const GREY = '#6b7280'
const RULE = '#d1d5db'

/** A plain letter-size report: a title, then lists of facts and tables. Column widths are shares of the page width. */
export function renderReportPdf(report: Report, fonts: PdfFonts): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'LETTER',
    margins: { top: PAGE.m, left: PAGE.m, right: PAGE.m, bottom: PAGE.m + 20 },
    bufferPages: true,
    font: '',
    info: { Title: report.title, Author: report.firmName }
  } as PDFKit.PDFDocumentOptions)
  const chunks: Buffer[] = []
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', c => chunks.push(c))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
  })
  doc.registerFont('regular', fonts.regular)
  doc.registerFont('bold', fonts.bold)

  const left = PAGE.m
  const right = PAGE.w - PAGE.m
  const bottom = PAGE.h - PAGE.m - 20
  let y = PAGE.m
  type Style = { size?: number, bold?: boolean, color?: string, align?: 'left' | 'right' }
  const set = (s: Style) => doc.font(s.bold ? 'bold' : 'regular').fontSize(s.size ?? 9).fillColor(s.color ?? INK)
  const heightOf = (str: string, width: number, s: Style = {}) => {
    set(s)
    return doc.heightOfString(str || ' ', { width, lineGap: 1.5 })
  }
  const put = (str: string, x: number, top: number, width: number, s: Style = {}) => {
    const h = heightOf(str, width, s)
    if (str) doc.text(str, x, top, { width, align: s.align ?? 'left', lineGap: 1.5, height: h + 2 })
    return top + h
  }
  const rule = (top: number, color = RULE, weight = 0.5) => doc.moveTo(left, top).lineTo(right, top).lineWidth(weight).strokeColor(color).stroke()
  const ensure = (needed: number) => {
    if (y + needed <= bottom) return false
    doc.addPage()
    y = PAGE.m
    return true
  }

  y = put(report.firmName, left, y, WIDTH, { size: 10, color: GREY }) + 2
  y = put(report.title, left, y, WIDTH, { size: 16, bold: true }) + 2
  if (report.subtitle) y = put(report.subtitle, left, y, WIDTH, { size: 10, color: GREY })
  y += 8
  rule(y, INK, 1)
  y += 14

  for (const section of report.sections) {
    if (section.heading) {
      ensure(40)
      y = put(section.heading, left, y, WIDTH, { size: 11, bold: true }) + 6
    }
    for (const f of section.facts ?? []) {
      ensure(16)
      if (f.rule) {
        rule(y)
        y += 4
      }
      put(f.label, left, y, WIDTH - 130, { bold: f.bold })
      y = put(f.value, right - 130, y, 130, { bold: f.bold, align: 'right' }) + 4
    }
    if (section.columns) {
      const total = section.columns.reduce((n, c) => n + c.width, 0)
      const cols = section.columns.map(c => ({ ...c, w: c.width / total * WIDTH }))
      const pad = 6
      const drawRow = (cells: string[], s: Style) => {
        const h = Math.max(...cols.map((c, i) => heightOf(cells[i] ?? '', c.w - pad, s)))
        const broke = ensure(h + 6)
        let x = left
        cols.forEach((c, i) => {
          put(cells[i] ?? '', c.align === 'right' ? x : x, y, c.w - pad + (c.align === 'right' ? pad : 0), { ...s, align: c.align })
          x += c.w
        })
        y += h + 5
        return broke
      }
      const header = () => {
        drawRow(cols.map(c => c.label), { size: 7.5, bold: true, color: GREY })
        rule(y - 2)
        y += 3
      }
      header()
      for (const row of section.rows ?? []) {
        const h = Math.max(...cols.map((c, i) => heightOf(row[i] ?? '', c.w - pad)))
        if (ensure(h + 6)) header()
        drawRow(row, {})
      }
      if (!section.rows?.length && section.empty) y = put(section.empty, left, y, WIDTH, { color: GREY }) + 5
      if (section.total) {
        rule(y - 2)
        y += 3
        drawRow(section.total, { bold: true })
      }
    }
    y += 14
  }
  if (report.footer) {
    ensure(30)
    y = put(report.footer, left, y, WIDTH, { size: 8, color: GREY })
  }

  const range = doc.bufferedPageRange()
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i)
    // Writing below the bottom margin would otherwise start a new page.
    doc.page.margins.bottom = 0
    set({ size: 8, color: GREY })
    doc.text(`Page ${i + 1} of ${range.count}`, left, PAGE.h - PAGE.m - 6, { width: WIDTH, align: 'right', lineBreak: false })
  }
  doc.end()
  return done
}
