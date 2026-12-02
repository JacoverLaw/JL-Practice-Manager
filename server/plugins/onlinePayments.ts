/** How often Confido is asked about new online payments. The Mini is not reachable from the internet, so it asks rather than waits to be told. */
const EVERY_MS = 10 * 60_000

export default defineNitroPlugin(() => {
  if (import.meta.prerender || process.env.JLPM_SKIP_PAYMENT_SYNC === '1') return
  const tick = async () => {
    try {
      const r = await runOnlinePaymentSync(null)
      if ('recorded' in r && r.recorded.length) console.info(`[online payments] recorded ${r.recorded.length} payment(s) from Confido`)
      for (const p of r.problems) console.warn(`[online payments] ${p}`)
    }
    catch (e) {
      console.warn('[online payments] check failed:', (e as { statusMessage?: string }).statusMessage ?? (e as Error).message)
    }
  }
  // First check a minute after start, so migrations and the rest of start-up finish first.
  setTimeout(tick, 60_000).unref?.()
  setInterval(tick, EVERY_MS).unref?.()
})
