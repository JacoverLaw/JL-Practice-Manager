/** Applies pending database migrations when the server starts. */
export default defineNitroPlugin(async () => {
  if (process.env.JLPM_SKIP_MIGRATIONS === '1' || import.meta.prerender) return
  const url = process.env.DATABASE_URL || useRuntimeConfig().databaseUrl
  if (!url) return
  await runMigrations(url, process.env.JLPM_MIGRATIONS_DIR || 'server/db/migrations')
})
