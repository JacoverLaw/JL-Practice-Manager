/** "Add new" in pickers: turning typed text into a starting form. */
import { describe, it, expect } from 'vitest'
import { guessContactType, parseAccountText, quickMatterPrefill, sameLabel, splitPersonName } from '../shared/pickers'

describe('guessContactType', () => {
  it('spots companies by their suffix or wording', () => {
    expect(guessContactType('Acme LLC')).toBe('company')
    expect(guessContactType('Acme, Inc.')).toBe('company')
    expect(guessContactType('Smith & Jones')).toBe('company')
    expect(guessContactType('Corsearch Holdings')).toBe('company')
    expect(guessContactType('example.com')).toBe('company')
  })
  it('falls back when nothing gives it away', () => {
    expect(guessContactType('Jane Smith')).toBe('person')
    expect(guessContactType('Jane Smith', 'company')).toBe('company')
    expect(guessContactType('Cohen')).toBe('person')
  })
})

describe('splitPersonName', () => {
  it('takes the last word as the last name', () => {
    expect(splitPersonName('Jane Q.  Smith')).toEqual({ firstName: 'Jane Q.', lastName: 'Smith' })
    expect(splitPersonName('Smith')).toEqual({ firstName: '', lastName: 'Smith' })
  })
  it('reads "Last, First"', () => {
    expect(splitPersonName('Smith, Jane')).toEqual({ firstName: 'Jane', lastName: 'Smith' })
  })
})

describe('parseAccountText', () => {
  it('splits a leading account number from the name', () => {
    expect(parseAccountText('6810 Software')).toEqual({ code: '6810', name: 'Software' })
    expect(parseAccountText('6810 - Software subscriptions')).toEqual({ code: '6810', name: 'Software subscriptions' })
    expect(parseAccountText('Software')).toEqual({ code: '', name: 'Software' })
    expect(parseAccountText('6810')).toEqual({ code: '6810', name: '' })
  })
})

describe('quickMatterPrefill', () => {
  const contacts = [{ id: 'a', displayName: 'Acme' }, { id: 'b', displayName: 'Acme Labs' }, { id: 'c', displayName: 'Jane Smith' }]
  it('picks the client the text starts with, longest name first', () => {
    expect(quickMatterPrefill('Acme Labs · HALCYON mark', contacts)).toEqual({ clientId: 'b', title: 'HALCYON mark' })
    expect(quickMatterPrefill('acme - opposition', contacts)).toEqual({ clientId: 'a', title: 'opposition' })
    expect(quickMatterPrefill('Jane Smith', contacts)).toEqual({ clientId: 'c', title: '' })
  })
  it('keeps the whole text as the title otherwise', () => {
    expect(quickMatterPrefill('Acmeville trademark', contacts)).toEqual({ clientId: undefined, title: 'Acmeville trademark' })
  })
})

describe('sameLabel', () => {
  it('ignores case and spacing', () => {
    expect(sameLabel(' acme  labs ', 'Acme Labs')).toBe(true)
    expect(sameLabel('Acme', 'Acme Labs')).toBe(false)
    expect(sameLabel('', 'Acme')).toBe(false)
  })
})
