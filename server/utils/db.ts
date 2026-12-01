import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../db/schema'

let _db: ReturnType<typeof createDb> | undefined

export function createDb(url: string) {
  const client = postgres(url, { max: 10, onnotice: () => {} })
  return Object.assign(drizzle(client, { schema }), { $client: client })
}

export function useDb() {
  if (!_db) {
    const url = process.env.DATABASE_URL || useRuntimeConfig().databaseUrl
    if (!url) throw new Error('DATABASE_URL is not set')
    _db = createDb(url)
  }
  return _db
}

export { schema }
