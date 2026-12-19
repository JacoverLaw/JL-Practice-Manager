/** Applies pending database migrations when the server starts, then rebuilds the "Ask your books" views. */
export default defineNitroPlugin(async () => {
  if (process.env.JLPM_SKIP_MIGRATIONS === '1' || import.meta.prerender) return
  const url = process.env.DATABASE_URL || useRuntimeConfig().databaseUrl
  if (!url) return
  await runMigrations(url, process.env.JLPM_MIGRATIONS_DIR || 'server/db/migrations')
  const db = createDb(url)
  try {
    await setupAskSchema(db)
  }
  catch (e) {
    // Not worth stopping the app over: questions fail until this works.
    console.error('Could not set up Ask your books:', e)
  }
  finally {
    await db.$client.end()
  }
})
