import { describe, it, expect } from 'vitest'
import { matterLabel, matterRef } from '../shared/practice'

describe('naming a matter', () => {
  it('leads with the client so matters sharing a title can be told apart', () => {
    expect(matterLabel({ title: 'General IP', clientName: 'Acme Corp' })).toBe('Acme Corp · General IP')
    expect(matterLabel({ title: 'ROCKET trademark', clientName: 'Jane Doe' })).toBe('Jane Doe · ROCKET trademark')
  })

  it('does not repeat a client already named in the title', () => {
    expect(matterLabel({ title: 'Acme Corp v. Widget Co', clientName: 'Acme Corp' })).toBe('Acme Corp v. Widget Co')
    expect(matterLabel({ title: 'acme corp general', clientName: 'Acme Corp' })).toBe('acme corp general')
  })

  it('drops a Clio number that only repeats the client and matter names', () => {
    expect(matterRef({ number: 'Acme Corp-General IP', title: 'General IP', clientName: 'Acme Corp' })).toBeNull()
    expect(matterRef({ number: 'ACME CORP - General IP', title: 'General IP', clientName: 'Acme Corp.' })).toBeNull()
    expect(matterRef({ number: 'Doe, Jane-ROCKET trademark', title: 'ROCKET trademark', clientName: 'Jane Doe' })).toBeNull()
  })

  it('keeps a number that says something new', () => {
    expect(matterRef({ number: '2026-0042', title: 'General IP', clientName: 'Acme Corp' })).toBe('2026-0042')
    expect(matterRef({ number: '00012-Acme Corp', title: 'General IP', clientName: 'Acme Corp' })).toBe('00012-Acme Corp')
    expect(matterRef({ number: '', title: 'General IP', clientName: 'Acme Corp' })).toBeNull()
  })
})
