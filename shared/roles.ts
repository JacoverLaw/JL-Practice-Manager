export const ROLES = ['owner', 'accountant'] as const
export type Role = (typeof ROLES)[number]

/**
 * Areas of the app. The accountant role is limited to the accounting module
 * and reports; everything else is owner-only.
 */
export const AREAS = ['practice', 'billing', 'trust', 'accounting', 'reports', 'settings'] as const
export type Area = (typeof AREAS)[number]

const ACCESS: Record<Role, readonly Area[]> = {
  owner: AREAS,
  accountant: ['accounting', 'reports']
}

export function canAccess(role: Role, area: Area): boolean {
  return ACCESS[role].includes(area)
}
