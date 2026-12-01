import { z } from 'zod'
import { ReportRange, csvMoney, toCsv } from '#shared/accounting'

const Params = z.object({ id: z.string().uuid() })

/** One account's register: every entry in the period with a running balance. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const { from, to, format } = await getValidatedQuery(event, ReportRange.parse)
  const register = await accountRegister(useDb(), id, { from, to })
  if (format !== 'csv') return register
  return sendCsv(event, `Register-${register.account.code}`, [
    ['Date', 'Description', 'Against', 'Debit', 'Credit', 'Balance'],
    ...(from ? [[from, 'Opening balance', '', '', '', csvMoney(register.openingCents)]] : []),
    ...register.lines.map(l => [l.date, l.memo, l.against, l.debitCents ? csvMoney(l.debitCents) : '', l.creditCents ? csvMoney(l.creditCents) : '', csvMoney(l.balanceCents)])
  ])
})
