import { z } from 'zod'
import { asc, eq } from 'drizzle-orm'
import { contacts, matters } from '../../db/schema'
import { intakeSteps, nextStep } from '#shared/intake'

const Params = z.object({ id: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  const { intake, contact, person, check, terms } = await loadIntake(db, id)
  // People at a company client, to choose who signs.
  const people = contact.type === 'company'
    ? await db.select({ id: contacts.id, displayName: contacts.displayName, email: contacts.email })
        .from(contacts).where(eq(contacts.companyId, contact.id)).orderBy(asc(contacts.displayName))
    : []
  const [matter] = intake.matterId
    ? await db.select({ id: matters.id, number: matters.number, title: matters.title }).from(matters).where(eq(matters.id, intake.matterId)).limit(1)
    : []
  const progress = { ...intake, hasConflictCheck: !!check }
  return {
    intake,
    contact,
    person,
    people,
    matter: matter ?? null,
    check,
    terms,
    checkCurrent: checkCoversTerms(check, terms),
    steps: intakeSteps(progress),
    next: nextStep(progress)
  }
})
