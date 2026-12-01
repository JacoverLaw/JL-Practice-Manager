/**
 * Creates a user. Usage:
 *   pnpm user:create --email you@example.com --name "Your Name" --role owner
 * The password is read from the JLPM_PASSWORD environment variable, or prompted.
 */
import { parseArgs } from 'node:util'
import { createInterface } from 'node:readline/promises'
import { Hash } from '@adonisjs/hash'
import { Scrypt } from '@adonisjs/hash/drivers/scrypt'
import { createDb } from '../server/utils/db'
import { users, auditLog } from '../server/db/schema'
import { ROLES, type Role } from '../shared/roles'

const { values } = parseArgs({
  options: { email: { type: 'string' }, name: { type: 'string' }, role: { type: 'string', default: 'owner' } }
})
if (!values.email || !values.name) throw new Error('--email and --name are required')
if (!ROLES.includes(values.role as Role)) throw new Error(`--role must be one of ${ROLES.join(', ')}`)
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set')

let password = process.env.JLPM_PASSWORD
if (!password) {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  password = await rl.question('Password (12+ characters): ')
  rl.close()
}
if (password.length < 12) throw new Error('Password must be at least 12 characters')

// Same hasher and defaults the app uses to verify at sign-in (nuxt-auth-utils).
const passwordHash = await new Hash(new Scrypt({})).make(password)

const db = createDb(process.env.DATABASE_URL)
const email = values.email.toLowerCase().trim()
const role = values.role as Role
await db.transaction(async (tx) => {
  const [u] = await tx.insert(users).values({ email, name: values.name!, role, passwordHash }).returning()
  await tx.insert(auditLog).values({ actor: 'system', action: 'user.created', entity: 'user', entityId: u!.id, after: { email, role } })
})
await db.$client.end()
console.log(`Created ${role} ${email}`)
