import type { Role } from './roles'

declare module '#auth-utils' {
  interface User {
    id: string
    email: string
    name: string
    role: Role
    totpEnabled: boolean
  }
}

export {}
