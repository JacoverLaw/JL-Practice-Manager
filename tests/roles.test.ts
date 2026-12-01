import { describe, it, expect } from 'vitest'
import { canAccess, AREAS } from '../shared/roles'

describe('role access', () => {
  it('lets the owner into every area', () => {
    for (const area of AREAS) expect(canAccess('owner', area)).toBe(true)
  })

  it('limits the accountant to accounting and reports', () => {
    const allowed = AREAS.filter(a => canAccess('accountant', a))
    expect(allowed).toEqual(['accounting', 'reports'])
  })
})
