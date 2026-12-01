import { describe, it, expect } from 'vitest'
import { newTotpSecret, totpFor, verifyTotp } from '../server/utils/totp'

describe('authenticator codes', () => {
  it('accepts the current code, with or without a space', () => {
    const secret = newTotpSecret()
    const code = totpFor(secret, 'user').generate()
    expect(verifyTotp(secret, code)).toBe(true)
    expect(verifyTotp(secret, `${code.slice(0, 3)} ${code.slice(3)}`)).toBe(true)
  })

  it('rejects a wrong code and a code for another secret', () => {
    const secret = newTotpSecret()
    const current = totpFor(secret, 'user').generate()
    const wrong = current === '000000' ? '000001' : '000000'
    expect(verifyTotp(secret, wrong)).toBe(false)
    expect(verifyTotp(newTotpSecret(), current)).toBe(false)
  })
})
