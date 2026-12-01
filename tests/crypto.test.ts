import { describe, it, expect, beforeAll } from 'vitest'
import { randomBytes } from 'node:crypto'
import { encryptSecret, decryptSecret } from '../server/utils/crypto'

beforeAll(() => {
  process.env.NUXT_SECRETS_KEY = randomBytes(32).toString('base64')
})

describe('secret encryption', () => {
  it('round-trips a value and never stores it in the clear', () => {
    const stored = encryptSecret('JBSWY3DPEHPK3PXP')
    expect(stored).not.toContain('JBSWY3DPEHPK3PXP')
    expect(decryptSecret(stored)).toBe('JBSWY3DPEHPK3PXP')
  })

  it('rejects a tampered value', () => {
    const buf = Buffer.from(encryptSecret('secret'), 'base64')
    buf[buf.length - 1]! ^= 1
    expect(() => decryptSecret(buf.toString('base64'))).toThrow()
  })

  it('refuses to run with a missing or short key', () => {
    const saved = process.env.NUXT_SECRETS_KEY
    process.env.NUXT_SECRETS_KEY = 'short'
    expect(() => encryptSecret('x')).toThrow(/32 bytes/)
    process.env.NUXT_SECRETS_KEY = saved
  })
})
