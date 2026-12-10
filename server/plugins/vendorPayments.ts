/** How often BILL and Wise are asked how vendor payments stand. Only runs a check when a payment is on its way. */
const EVERY_MS = 5 * 60_000

export default defineNitroPlugin(() => {
  if (import.meta.prerender || process.env.JLPM_SKIP_PAYMENT_SYNC === '1') return
  const tick = async () => {
    try {
      const r = await runVendorPaymentSync()
      if (r.recorded.length) console.info(`[vendor payments] recorded ${r.recorded.length} vendor payment(s) sent`)
      for (const p of r.problems) console.warn(`[vendor payments] ${p}`)
    }
    catch (e) {
      console.warn('[vendor payments] check failed:', (e as { statusMessage?: string }).statusMessage ?? (e as Error).message)
    }
  }
  setTimeout(tick, 90_000).unref?.()
  setInterval(tick, EVERY_MS).unref?.()
})
