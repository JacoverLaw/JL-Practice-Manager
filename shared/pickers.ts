/**
 * Helpers for "Add new" in pickers: when what was typed in a client, matter,
 * vendor or account picker matches nothing, the picker offers to add it and
 * these turn the typed text into a sensible starting form.
 */

const COMPANY_WORDS = /\b(llc|l\.l\.c|inc|incorporated|corp|corporation|co|company|ltd|limited|llp|lp|pllc|plc|pc|p\.c|gmbh|ag|sa|s\.a|srl|bv|b\.v|pty|group|holdings|partners|associates|bank|trust|university|college|foundation|institute|agency|office|department|dept|services|solutions|studio|studios|labs|media|press|systems|technologies|technology|international|enterprises|ventures|capital|uspto|court|clerk)\b\.?|&|\.com\b|\.io\b/i

/** A person or a company, guessed from a typed name. Falls back to `fallback` when nothing gives it away. */
export function guessContactType(name: string, fallback: 'person' | 'company' = 'person'): 'person' | 'company' {
  const text = name.trim()
  if (!text) return fallback
  if (COMPANY_WORDS.test(text)) return 'company'
  return fallback
}

/** "Jane Q. Smith" as first "Jane Q." and last "Smith"; "Smith, Jane" as first "Jane" and last "Smith". */
export function splitPersonName(name: string): { firstName: string, lastName: string } {
  const text = name.trim().replace(/\s+/g, ' ')
  const comma = text.indexOf(',')
  if (comma > 0) return { firstName: text.slice(comma + 1).trim(), lastName: text.slice(0, comma).trim() }
  const parts = text.split(' ')
  if (parts.length === 1) return { firstName: '', lastName: parts[0] ?? '' }
  return { firstName: parts.slice(0, -1).join(' '), lastName: parts.at(-1) ?? '' }
}

/** "6810 Software" as number 6810 and name "Software"; text without a leading number is all name. */
export function parseAccountText(text: string): { code: string, name: string } {
  const m = text.trim().match(/^(\d{3,6})\b[\s\-–·:.]*(.*)$/)
  if (m) return { code: m[1]!, name: m[2]!.trim() }
  return { code: '', name: text.trim() }
}

/**
 * A new matter from typed text. Matter pickers show "Client · Matter", so the
 * text may start with a client's name: then that client is chosen and the rest
 * becomes the title. Otherwise all of it is the title.
 */
export function quickMatterPrefill(text: string, contacts: { id: string, displayName: string }[]): { clientId: string | undefined, title: string } {
  const typed = text.trim().replace(/\s+/g, ' ')
  const lower = typed.toLowerCase()
  let best: { id: string, name: string } | undefined
  for (const c of contacts) {
    const name = c.displayName.trim().replace(/\s+/g, ' ')
    if (!name) continue
    const n = name.toLowerCase()
    const starts = lower === n || (lower.startsWith(n) && /^[\s·\-–:,/|]/.test(lower.slice(n.length)))
    if (starts && (!best || name.length > best.name.length)) best = { id: c.id, name }
  }
  if (!best) return { clientId: undefined, title: typed }
  const title = typed.slice(best.name.length).replace(/^[\s·\-–:,/|]+/, '').trim()
  return { clientId: best.id, title }
}

/** True when the typed text is exactly the label of an item already listed, so "Add new" is not offered. */
export function sameLabel(typed: string, label: unknown): boolean {
  const a = typed.trim().replace(/\s+/g, ' ').toLowerCase()
  return !!a && String(label ?? '').trim().replace(/\s+/g, ' ').toLowerCase() === a
}
