/** How often Plaid is asked for new bank transactions. The Mini is not reachable from the internet, so it asks rather than waits to be told. */
const EVERY_MS = 2 * 60 * 60_000

export default defineNitroPlugin(() => {
  if (import.meta.prerender || process.env.JLPM_SKIP_PAYMENT_SYNC === '1') return
  const tick = async () => {
    try {
      const r = await runBankFeedSync(useDb())
      if (r.added) console.info(`[bank feed] brought in ${r.added} new bank line(s)`)
      for (const p of r.problems) console.warn(`[bank feed] ${p}`)
    }
    catch (e) {
      console.warn('[bank feed] check failed:', (e as { statusMessage?: string }).statusMessage ?? (e as Error).message)
    }
  }
  setTimeout(tick, 2 * 60_000).unref?.()
  setInterval(tick, EVERY_MS).unref?.()
})
