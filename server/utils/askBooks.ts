import Anthropic from '@anthropic-ai/sdk'
import type postgres from 'postgres'
import { z } from 'zod'
import type { Role } from '#shared/roles'
import { AskAnswer, type AskReply, type AskTurn, type AskQueryLog } from '#shared/ask'
import { describeViews, runAskQuery, ASK_MAX_ROWS } from './askViews'
import { firmToday, ledgerFail } from './ledger'

type BetaMessage = Anthropic.Beta.BetaMessage
type BetaMessageParam = Anthropic.Beta.BetaMessageParam
type CreateParams = Anthropic.Beta.MessageCreateParamsNonStreaming

/** Sends one request to Claude. Tests pass a stand-in. */
export type AskModel = (params: CreateParams) => Promise<BetaMessage>

export const ASK_MODEL = 'claude-opus-5-5'
const MAX_ROUNDS = 12

const { $schema: _, ...ANSWER_SCHEMA } = z.toJSONSchema(AskAnswer) as Record<string, unknown>

const TOOL: Anthropic.Beta.BetaTool = {
  name: 'run_query',
  description: `Runs one read-only PostgreSQL SELECT against the firm's data and returns the rows as JSON (at most ${ASK_MAX_ROWS}). Only the ask.* views listed in the system prompt can be read. Aggregate in SQL (sum, count, group by) rather than fetching many rows.`,
  input_schema: {
    type: 'object',
    properties: {
      sql: { type: 'string', description: 'One SELECT statement. No semicolons.' },
      purpose: { type: 'string', description: 'A few plain words on what this query finds, shown to the user, e.g. "USPTO charges on the bank feed in 2026".' }
    },
    required: ['sql', 'purpose'],
    additionalProperties: false
  },
  strict: true
}

/** Fixed per role, so it stays cached between questions. */
export function askSystemPrompt(role: Role) {
  return `You answer questions about the books and practice of Jacover Law, a one-lawyer intellectual property firm in Illinois (trademarks and copyrights), using its practice management app's data. The person asking is ${role === 'owner' ? 'the firm\'s owner, Aric' : 'the firm\'s outside accountant, who sees only the money side: the books, bank, bills, payroll, invoices and payments'}.

How to work:
- Use the run_query tool to look things up. Never answer a question about the data from memory or by guessing; every figure you give must come from a query result.
- Start by checking what is there (for example, which accounts or bank descriptions match) before you total anything. Search text with ILIKE and several spellings (for "USPTO fees": the account names, bank descriptions like '%USPTO%' or '%PATENT AND TRADEMARK%', memos, bill lines and client costs).
- Prefer the books (ask.ledger_lines) for what the firm earned and spent. Use the bank feed, bills and client costs to explain or to cover what is not yet in the books, and say which source a figure comes from.
- If the question is ambiguous (which year, which client), pick the most likely reading, say which one you used, and answer.
- You can only read. If asked to change something, say that it has to be done in the app.

Things to know about this firm's data:
- The books are cash basis: income is money received and expenses are money paid. Invoices and vendor bills post nothing to the books until they are paid. The firm is an S corporation; payroll runs through Gusto.
- The app's books formally start on January 1, 2027, from opening balances. Bookkeeping for 2026 and earlier was done in Clio Accounting, so ledger figures before 2027 may be partial or test entries. If a question is about 2026 or earlier and the books look thin, say so and use the bank feed, invoices and payments instead, noting the limits.
- Invoices, payments, time and costs copied from Clio are marked from_clio, or are simply older records. Payments copied from Clio are not in this app's books.
- Costs the firm pays for a client and bills on (USPTO and foreign filing fees, foreign associates, searches) may sit in 1300 Client costs advanced (an asset) or 6750 Client costs paid rather than in an overhead expense account, so "what did we spend on filing fees" may need the books, the bank feed, bills and ask.client_costs together. Check the account names rather than assuming.
- Money in the trust (IOLTA) account belongs to clients, never to the firm.
- "This year" means the calendar year of today's date, which is given with each question. Dates are in the firm's time zone (America/Chicago).

The views you can read (all amounts are US dollars):

${describeViews(role)}

Your final reply is JSON in the required format:
- answer: the direct answer first, in one or two short plain-English paragraphs, with the key figures written as dollars (for example $1,250.00). No markdown headings or bullet syntax. Separate paragraphs with a blank line.
- table: when a breakdown helps (by month, by account, by client, a list of items), the rows to show, with short column headings, amounts formatted as dollars; null otherwise. At most 50 rows.
- caveats: anything the reader should know about how complete the figure is (for example "2026 books are in Clio Accounting; this uses the bank feed"), or null.`
}

/** The real model: Claude, through the Anthropic API, with the firm's key. */
export function claudeAskModel(apiKey: string): AskModel {
  const client = new Anthropic({ apiKey, maxRetries: 2, timeout: 180_000 })
  return async (params) => {
    try {
      return await client.beta.messages.create(params)
    }
    catch (e) {
      if (e instanceof Anthropic.AuthenticationError) throw ledgerFail(400, 'Anthropic turned down the API key. Check it under Settings, Integrations.')
      if (e instanceof Anthropic.RateLimitError) throw ledgerFail(429, 'Claude is busy. Try again in a minute.')
      if (e instanceof Anthropic.BadRequestError) throw ledgerFail(400, `Claude could not take this question: ${e.message}`)
      if (e instanceof Anthropic.APIError) throw ledgerFail(502, 'Claude did not answer. Try again in a minute.')
      throw e
    }
  }
}

/**
 * Answers one question: Claude writes SELECTs, they run as the role's
 * read-only reader, and the loop ends with Claude's answer in a fixed shape.
 * `history` is the earlier questions and answers of the same conversation.
 */
export async function askBooks(input: {
  question: string
  history: AskTurn[]
  role: Role
  reader: ReturnType<typeof postgres>
  model: AskModel
  today?: string
}): Promise<AskReply> {
  const messages: BetaMessageParam[] = []
  for (const turn of input.history) {
    messages.push({ role: 'user', content: turn.question })
    messages.push({ role: 'assistant', content: turn.answer })
  }
  messages.push({ role: 'user', content: `Today is ${input.today ?? firmToday()}.\n\n${input.question}` })

  const queries: AskQueryLog[] = []
  const system: Anthropic.Beta.BetaTextBlockParam[] = [{ type: 'text', text: askSystemPrompt(input.role), cache_control: { type: 'ephemeral' } }]

  for (let round = 0; ; round++) {
    const last = round >= MAX_ROUNDS
    const res = await input.model({
      model: ASK_MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system,
      tools: [TOOL],
      // After many lookups, make it answer with what it has.
      tool_choice: last ? { type: 'none' } : { type: 'auto' },
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: ANSWER_SCHEMA } },
      messages
    } as CreateParams)

    if (res.stop_reason === 'refusal') throw ledgerFail(422, 'Claude would not answer that question.')
    if (res.stop_reason === 'max_tokens') throw ledgerFail(502, 'Claude\'s answer ran too long. Try a narrower question.')

    const uses = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use')
    if (res.stop_reason === 'tool_use' && uses.length && !last) {
      messages.push({ role: 'assistant', content: res.content as Anthropic.Beta.BetaContentBlockParam[] })
      const results: Anthropic.Beta.BetaToolResultBlockParam[] = []
      for (const use of uses) {
        const args = use.input as { sql?: unknown, purpose?: unknown }
        const sqlText = typeof args.sql === 'string' ? args.sql : ''
        const purpose = typeof args.purpose === 'string' ? args.purpose : ''
        try {
          const r = await runAskQuery(input.reader, sqlText)
          queries.push({ purpose, sql: sqlText, rowCount: r.rowCount, error: null })
          let body = JSON.stringify(r)
          if (body.length > 60_000) body = JSON.stringify({ ...r, rows: r.rows.slice(0, 40), note: 'Too much to show: only the first 40 rows are here. Aggregate in SQL instead.' })
          results.push({ type: 'tool_result', tool_use_id: use.id, content: body })
        }
        catch (e) {
          const message = (e as Error)?.message || 'The query failed.'
          queries.push({ purpose, sql: sqlText, rowCount: 0, error: message })
          results.push({ type: 'tool_result', tool_use_id: use.id, content: `Error: ${message}`, is_error: true })
        }
      }
      messages.push({ role: 'user', content: results })
      continue
    }

    const text = res.content.flatMap(b => (b.type === 'text' ? [b.text] : [])).join('')
    let parsed: unknown
    try { parsed = JSON.parse(text) }
    catch { throw ledgerFail(502, 'Claude\'s answer came back incomplete. Try again.') }
    const ok = AskAnswer.safeParse(parsed)
    if (!ok.success) throw ledgerFail(502, 'Claude\'s answer was not in the expected shape. Try again.')
    return { ...ok.data, queries }
  }
}
