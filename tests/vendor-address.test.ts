import { describe, it, expect } from 'vitest'
import { VendorAddress, guessAddress, COUNTRY_ITEMS } from '../shared/vendorAddress'

const hk = { name: 'Chang Tsi & Partners', email: 'account@changtsi.com', line1: 'FLAT/RM 01-02 17/F WORKINGFIELD COMMERCIAL BLDG 408-412', line2: '', city: 'Hong Kong', state: '', zip: '', country: 'HK' }

describe('vendor addresses for BILL', () => {
  it('takes a Hong Kong address with no state or postal code', () => {
    const r = VendorAddress.safeParse(hk)
    expect(r.success).toBe(true)
    expect(r.data).toMatchObject({ country: 'HK', state: null, zip: null, line2: null })
  })
  it('names the field at fault', () => {
    const us = VendorAddress.safeParse({ ...hk, country: 'US' })
    expect(us.error!.issues[0]).toMatchObject({ path: ['state'], message: 'Enter the two-letter state, like IL' })
    const noCountry = VendorAddress.safeParse({ ...hk, country: '' })
    expect(noCountry.error!.issues[0]!.message).toBe('Choose the country')
    expect(VendorAddress.safeParse({ ...hk, city: ' ' }).error!.issues[0]!.path).toEqual(['city'])
    expect(VendorAddress.safeParse({ ...hk, email: 'nope' }).error!.issues[0]!.path).toEqual(['email'])
  })
  it('still requires state and ZIP in the US', () => {
    expect(VendorAddress.safeParse({ ...hk, country: 'us', city: 'Chicago', state: 'il', zip: '60601' }).data).toMatchObject({ country: 'US', state: 'IL', zip: '60601' })
    expect(VendorAddress.safeParse({ ...hk, country: 'US', state: 'IL', zip: '606' }).error!.issues[0]!.path).toEqual(['zip'])
  })
  it('reads the country from a contact\'s address', () => {
    expect(guessAddress('FLAT/RM 01-02 17/F Workingfield Commercial Bldg, 408-412 Jaffe Road, Wanchai, Hong Kong')).toMatchObject({ country: 'HK', city: 'Hong Kong' })
    expect(guessAddress('Leopoldstr. 1\n80802 München\nGermany')).toMatchObject({ country: 'DE', line1: 'Leopoldstr. 1', zip: '80802', city: 'München' })
    expect(guessAddress('233 S Wacker Dr, Chicago, IL 60606')).toMatchObject({ country: 'US', state: 'IL', zip: '60606', city: 'Chicago' })
    expect(guessAddress('Somewhere unclear')).toMatchObject({ country: '', line1: 'Somewhere unclear' })
  })
  it('lists countries by name with the common ones first', () => {
    expect(COUNTRY_ITEMS[0]).toEqual({ label: 'United States', value: 'US' })
    expect(COUNTRY_ITEMS.find(c => c.value === 'HK')!.label).toBe('Hong Kong SAR China')
  })
})
