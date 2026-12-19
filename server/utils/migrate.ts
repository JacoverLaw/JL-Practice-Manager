import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { createDb } from './db'
import { dropAskSchema } from './askViews'

export async function runMigrations(url: string, folder = 'server/db/migrations') {
  const db = createDb(url)
  try {
    // "Ask your books" views read many tables; they are rebuilt after
    // migrations, so take them away first and no migration trips over them.
    await dropAskSchema(db)
    await migrate(db, { migrationsFolder: folder })
  }
  finally {
    await db.$client.end()
  }
}
