import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { createDb } from './db'

export async function runMigrations(url: string, folder = 'server/db/migrations') {
  const db = createDb(url)
  try {
    await migrate(db, { migrationsFolder: folder })
  }
  finally {
    await db.$client.end()
  }
}
