import { TOTP, Secret } from 'otpauth'

export function newTotpSecret(): string {
  return new Secret({ size: 20 }).base32
}

export function totpFor(secretBase32: string, label: string) {
  return new TOTP({ issuer: 'JL Practice Manager', label, secret: Secret.fromBase32(secretBase32), digits: 6, period: 30 })
}

/** Accepts the current code and one step either side to allow for clock drift. */
export function verifyTotp(secretBase32: string, code: string): boolean {
  const token = code.split(' ').join('')
  return totpFor(secretBase32, 'user').validate({ token, window: 1 }) !== null
}
