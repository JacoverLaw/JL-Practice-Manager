import { z } from 'zod'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { conflictChecks, contacts, intakes } from '../../db/schema'
import { INTAKE_CLOSED_STAGES, INTAKE_OPEN_STAGES, nextStep } from '#shared/intake'

const Query = z.object({ closed: z.enum(['true', 'false']).default('false') })

/** The Intake board: open prospects, or with closed=true the ones that are done. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const q = await getValidatedQuery(event, Query.parse)
  const stages = q.closed === 'true' ? INTAKE_CLOSED_STAGES : INTAKE_OPEN_STAGES
  const rows = await useDb().select({
    id: intakes.id,
    title: intakes.title,
    stage: intakes.stage,
    source: intakes.source,
    referredBy: intakes.referredBy,
    consultAt: intakes.consultAt,
    conflictClearedAt: intakes.conflictClearedAt,
    letterSentAt: intakes.letterSentAt,
    letterSignedAt: intakes.letterSignedAt,
    closedAt: intakes.closedAt,
    closedReason: intakes.closedReason,
    matterId: intakes.matterId,
    createdAt: intakes.createdAt,
    updatedAt: intakes.updatedAt,
    contactId: intakes.contactId,
    contactName: contacts.displayName,
    contactType: contacts.type,
    personName: sql<string | null>`(select p.display_name from contacts p where p.id = "intakes"."person_id")`,
    hasConflictCheck: sql<boolean>`exists (select 1 from ${conflictChecks} cc where cc.intake_id = "intakes"."id")`
  }).from(intakes)
    .innerJoin(contacts, eq(contacts.id, intakes.contactId))
    .where(and(inArray(intakes.stage, [...stages])))
    .orderBy(desc(intakes.updatedAt))
  return { rows: rows.map(r => ({ ...r, next: nextStep(r) })) }
})
