import type { H3Event } from 'h3'
import { toCsv } from '#shared/accounting'

/** Sends rows as a CSV download. The leading mark makes Excel read it as UTF-8. */
export function sendCsv(event: H3Event, name: string, rows: (string | number | null | undefined)[][]) {
  setResponseHeaders(event, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="${name.replace(/[^A-Za-z0-9._-]+/g, '-')}.csv"`,
    'cache-control': 'no-store'
  })
  return '﻿' + toCsv(rows)
}
