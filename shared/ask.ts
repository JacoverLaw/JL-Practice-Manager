import { z } from 'zod'

/** The shape Claude's final reply to a question must take. */
export const AskAnswer = z.object({
  answer: z.string(),
  table: z.object({
    columns: z.array(z.string()),
    rows: z.array(z.array(z.string()))
  }).nullable(),
  caveats: z.string().nullable()
})
export type AskAnswer = z.infer<typeof AskAnswer>

/** One query Claude ran on the way, shown under "How I found this". */
export interface AskQueryLog {
  purpose: string
  sql: string
  rowCount: number
  error: string | null
}

export type AskReply = AskAnswer & { queries: AskQueryLog[] }

/** An earlier question and answer in the same conversation, sent back for follow-ups. */
export interface AskTurn {
  question: string
  answer: string
}

export const ASK_QUESTION_MAX = 1000
export const ASK_HISTORY_MAX = 6

/** Suggestions on the empty page, by what the role can see. */
export const ASK_EXAMPLES = {
  money: [
    'What did we spend on USPTO fees this year?',
    'Which expense accounts went up most compared with last year?',
    'How much do clients owe us, and what is more than 60 days late?',
    'What did we pay each vendor this year, and who needs a 1099?'
  ],
  practice: [
    'Who were our top 10 clients by money received this year?',
    'How many hours did I bill each month this year?',
    'Which open matters have unbilled time or costs, and how much?'
  ]
} as const
