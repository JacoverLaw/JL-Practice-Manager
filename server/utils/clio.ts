import { eq } from 'drizzle-orm'
import { integrations } from '../db/schema'

/** Everything secret about the Clio connection; stored encrypted as one blob. */
export interface ClioSecrets {
  clientId: string
  clientSecret: string
  accessToken?: string
  refreshToken?: string
  /** Epoch ms after which the access token must be refreshed. */
  expiresAt?: number
}

export function clioSettings() {
  const { clio } = useRuntimeConfig()
  return { baseUrl: clio.baseUrl.replace(/\/+$/, ''), redirectUri: clio.redirectUri }
}

export async function loadClio() {
  const [row] = await useDb().select().from(integrations).where(eq(integrations.key, 'clio')).limit(1)
  const secrets = row?.secretsEnc ? JSON.parse(decryptSecret(row.secretsEnc)) as ClioSecrets : null
  return { row: row ?? null, secrets }
}

export async function saveClio(secrets: ClioSecrets | null, extra: { accountLabel?: string | null, connectedAt?: Date | null } = {}) {
  const values = {
    secretsEnc: secrets ? encryptSecret(JSON.stringify(secrets)) : null,
    updatedAt: new Date(),
    ...extra
  }
  await useDb().insert(integrations).values({ key: 'clio', ...values })
    .onConflictDoUpdate({ target: integrations.key, set: values })
}

interface TokenResponse { access_token: string, refresh_token?: string, expires_in: number }

/** Trades an authorization code or a refresh token for an access token. */
export async function clioToken(secrets: ClioSecrets, grant: { code: string } | { refreshToken: string }): Promise<ClioSecrets> {
  const { baseUrl, redirectUri } = clioSettings()
  const body = new URLSearchParams({
    client_id: secrets.clientId,
    client_secret: secrets.clientSecret,
    ...('code' in grant
      ? { grant_type: 'authorization_code', code: grant.code, redirect_uri: redirectUri }
      : { grant_type: 'refresh_token', refresh_token: grant.refreshToken })
  })
  const res = await fetch(`${baseUrl}/oauth/token`, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } })
  if (!res.ok) {
    // Clio's error body can echo what was sent, so only the status is surfaced.
    throw createError({ statusCode: 502, statusMessage: `Clio refused the sign-in (status ${res.status}). Check the key and secret.` })
  }
  const token = await res.json() as TokenResponse
  return {
    ...secrets,
    accessToken: token.access_token,
    refreshToken: token.refresh_token ?? secrets.refreshToken,
    // Refresh a minute early so a request never goes out with a token about to lapse.
    expiresAt: Date.now() + Math.max(0, token.expires_in - 60) * 1000
  }
}

/**
 * Calls the Clio API as the connected user, refreshing the access token first
 * when it has run out. `path` is relative to /api/v4, e.g. "/users/who_am_i.json".
 */
export async function clioFetch<T>(path: string, query: Record<string, string | number> = {}): Promise<T> {
  let { secrets } = await loadClio()
  if (!secrets?.accessToken) throw createError({ statusCode: 409, statusMessage: 'Clio is not connected' })

  if (secrets.expiresAt && Date.now() >= secrets.expiresAt) {
    if (!secrets.refreshToken) throw createError({ statusCode: 409, statusMessage: 'The Clio connection has expired. Connect again.' })
    secrets = await clioToken(secrets, { refreshToken: secrets.refreshToken })
    await saveClio(secrets)
  }

  const url = new URL(`${clioSettings().baseUrl}/api/v4${path}`)
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v))
  const res = await fetch(url, { headers: { authorization: `Bearer ${secrets.accessToken}` } })
  if (res.status === 401) throw createError({ statusCode: 409, statusMessage: 'Clio no longer accepts this connection. Connect again.' })
  if (!res.ok) throw createError({ statusCode: 502, statusMessage: `Clio returned an error (status ${res.status})` })
  return await res.json() as T
}
