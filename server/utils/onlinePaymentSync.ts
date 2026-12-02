import { confidoApi, loadConfido, syncOnlinePayments } from './confido'

let running: Promise<unknown> | null = null

/** One check of Confido at a time, whether started by the timer or from the screen. */
export async function runOnlinePaymentSync(userId: string | null = null) {
  if (running) {
    await running.catch(() => {})
  }
  const db = useDb()
  const c = await loadConfido(db)
  if (!c.apiKey) return { checked: 0, recorded: [], problems: [] as string[], skipped: 'Confido is not connected.' }
  const job = syncOnlinePayments(db, confidoApi(c.apiKey, c.settings.environment), c.settings, userId)
  running = job
  try {
    return await job
  }
  finally {
    if (running === job) running = null
  }
}
