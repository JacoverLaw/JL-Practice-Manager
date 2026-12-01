import type { H3Event } from 'h3'
import { auditLog } from '../db/schema'

export interface AuditInput {
  action: string
  entity: string
  entityId?: string | null
  before?: unknown
  after?: unknown
  /** Overrides the signed-in user, for events like a failed sign-in. */
  actor?: string
  userId?: string | null
}

type Writer = { insert: ReturnType<typeof useDb>['insert'] }

/**
 * Writes one audit entry. Pass a transaction as `tx` so the entry commits or
 * rolls back together with the change it describes.
 */
export async function audit(event: H3Event | null, input: AuditInput, tx?: Writer) {
  const session = event ? await getUserSession(event) : null
  const user = session?.user
  await (tx ?? useDb()).insert(auditLog).values({
    userId: input.userId ?? user?.id ?? null,
    actor: input.actor ?? user?.email ?? 'system',
    action: input.action,
    entity: input.entity,
    entityId: input.entityId ?? null,
    before: input.before ?? null,
    after: input.after ?? null,
    ip: event ? getRequestIP(event, { xForwardedFor: true }) ?? null : null
  })
}
