import { z } from 'zod'

/** ISO 3166 two-letter codes BILL accepts for a vendor's country. */
export const COUNTRY_CODES = ('AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ '
  + 'DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP '
  + 'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ '
  + 'OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TG TH TJ TK TL TM TN TO TR TT TV TW TZ '
  + 'UA UG US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW').split(' ')

const names = new Intl.DisplayNames(['en'], { type: 'region' })
export const countryName = (code: string) => names.of(code) ?? code
/** For a picker: common countries for the firm first, then the rest by name. */
const FIRST = ['US', 'CA', 'GB', 'CN', 'HK', 'TW', 'JP', 'KR', 'DE', 'FR', 'IN', 'AU', 'MX', 'BR']
export const COUNTRY_ITEMS = [
  ...FIRST.map(c => ({ label: countryName(c), value: c })),
  ...COUNTRY_CODES.filter(c => !FIRST.includes(c)).map(c => ({ label: countryName(c), value: c })).sort((a, b) => a.label.localeCompare(b.label))
]

/** Places where a state or province and a postal code are part of every address. */
export const NEEDS_REGION = ['US', 'CA']

/** A vendor's mailing address as BILL takes it. Outside the US and Canada, state and postal code may be blank. */
export const VendorAddress = z.object({
  name: z.string().trim().min(1, 'Enter the vendor\'s name').max(100),
  email: z.string().trim().max(200).nullish().transform(v => v || null).refine(v => !v || z.email().safeParse(v).success, 'That email address does not look right'),
  line1: z.string().trim().min(1, 'Enter the street address').max(200),
  line2: z.string().trim().max(200).nullish().transform(v => v || null),
  city: z.string().trim().min(1, 'Enter the city').max(100),
  state: z.string().trim().max(100).nullish().transform(v => v ? v : null),
  zip: z.string().trim().max(20).nullish().transform(v => v || null),
  country: z.string().trim().transform(v => v.toUpperCase()).refine(v => COUNTRY_CODES.includes(v), 'Choose the country')
}).superRefine((v, ctx) => {
  if (v.country === 'US') {
    if (!v.state || !/^[A-Za-z]{2}$/.test(v.state)) ctx.addIssue({ code: 'custom', path: ['state'], message: 'Enter the two-letter state, like IL' })
    if (!v.zip || !/^\d{5}(-\d{4})?$/.test(v.zip)) ctx.addIssue({ code: 'custom', path: ['zip'], message: 'Enter the five-digit ZIP code' })
  }
  else if (v.country === 'CA') {
    if (!v.state) ctx.addIssue({ code: 'custom', path: ['state'], message: 'Enter the province, like ON' })
    if (!v.zip) ctx.addIssue({ code: 'custom', path: ['zip'], message: 'Enter the postal code' })
  }
}).transform(v => ({ ...v, state: v.state && v.country === 'US' ? v.state.toUpperCase() : v.state }))
export type VendorAddress = z.infer<typeof VendorAddress>

const ALIASES: Record<string, string> = { 'USA': 'US', 'U.S.A.': 'US', 'UNITED STATES OF AMERICA': 'US', 'UK': 'GB', 'ENGLAND': 'GB', 'PRC': 'CN', 'P.R. CHINA': 'CN', "PEOPLE'S REPUBLIC OF CHINA": 'CN', 'HONG KONG SAR': 'HK', 'HONG KONG': 'HK', 'HK': 'HK', 'MACAU': 'MO', 'MACAO': 'MO', 'MAINLAND CHINA': 'CN', 'KOREA': 'KR', 'SOUTH KOREA': 'KR', 'REPUBLIC OF KOREA': 'KR', 'TAIWAN, R.O.C.': 'TW', 'R.O.C.': 'TW' }
const byName = new Map(COUNTRY_CODES.map(c => [countryName(c).toUpperCase(), c]))
const countryOf = (s: string) => { const k = s.trim().replace(/\.$/, '').toUpperCase(); return ALIASES[k] ?? byName.get(k) ?? null }

/** Best guess at the form's fields from a contact's free-text address. Leaves blank what it cannot tell. */
export function guessAddress(text: string | null | undefined) {
  const out = { line1: '', line2: '', city: '', state: '', zip: '', country: '' }
  const parts = String(text ?? '').split(/\n|,/).map(s => s.trim()).filter(Boolean)
  if (!parts.length) return out
  const us = parts.join(', ').match(/^(.+?),\s*([^,]+?),\s*([A-Z]{2})\s+(\d{5}(?:-\d{4})?)(?:,\s*(?:USA|US|United States))?\s*$/)
  if (us) return { ...out, line1: us[1]!, city: us[2]!, state: us[3]!, zip: us[4]!, country: 'US' }
  const country = countryOf(parts.at(-1)!)
  if (!country) return { ...out, line1: parts.join(', ') }
  const rest = parts.slice(0, -1)
  // City-states: the country is also the city.
  const CITY_STATES: Record<string, string> = { HK: 'Hong Kong', SG: 'Singapore', MO: 'Macau', MC: 'Monaco' }
  if (CITY_STATES[country] || rest.length < 2) return { ...out, country, line1: rest.join(', '), city: CITY_STATES[country] ?? '' }
  const cityPart = rest.at(-1)!
  const zip = cityPart.match(/\b[A-Z0-9]{2,5}[- ]?[A-Z0-9]{0,4}\d\b/i)?.[0] ?? ''
  return { ...out, country, line1: rest.slice(0, -1).join(', '), zip, city: cityPart.replace(zip, '').trim() || cityPart }
}
