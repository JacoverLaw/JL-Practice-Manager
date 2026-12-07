import { eq } from 'drizzle-orm'
import { integrations } from '../db/schema'
import { CaptureOptions } from '#shared/timeCapture'
import { decryptSecret, encryptSecret } from './crypto'
import { getSetting, putSetting, deleteSetting } from './settings'

import { ledgerFail as fail } from './ledger'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * Read-only access to the firm's Gmail and Google Calendar, used only when
 * time is captured for a day. Nothing runs in the background. Google sends the
 * browser back to a fixed local address, so connecting happens on the Mini.
 */

/** Read sent mail headers and snippets, and calendar events. Neither can change anything. */
export const REQUIRED_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/calendar.events.readonly'
]
/**
 * Google Drive, for the client and matter folders. Full Drive access is asked
 * for because the narrower "files this app made" access cannot see the
 * folders Clio made. The app only reads Drive for now. Unticking it on
 * Google's screen leaves time capture working.
 */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive'
export const GOOGLE_SCOPES = [...REQUIRED_SCOPES, DRIVE_SCOPE]

export interface GoogleSecrets {
  clientId: string
  clientSecret: string
  accessToken?: string
  refreshToken?: string
  /** Epoch ms after which the access token must be refreshed. */
  expiresAt?: number
  /** What Google allowed at the last Connect. Missing on connections made before Drive was added. */
  scopes?: string[]
}

/** Whether the connection may read Drive. */
export const googleHasDrive = (secrets: GoogleSecrets | null | undefined) => !!secrets?.refreshToken && !!secrets.scopes?.includes(DRIVE_SCOPE)

export function googleSettings() {
  const { google } = useRuntimeConfig()
  return { redirectUri: google.redirectUri }
}

/** JLPM_GOOGLE_URL points every Google address at a stand-in, for tests. Never set on the Mini. */
function base(kind: 'auth' | 'token' | 'gmail' | 'calendar' | 'drive' | 'forms' | 'docs') {
  const fake = process.env.JLPM_GOOGLE_URL
  if (fake) return fake
  return {
    auth: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com',
    gmail: 'https://gmail.googleapis.com',
    calendar: 'https://www.googleapis.com',
    drive: 'https://www.googleapis.com',
    forms: 'https://forms.googleapis.com',
    docs: 'https://docs.googleapis.com'
  }[kind]
}

export function googleAuthUrl(clientId: string, redirectUri: string, state: string) {
  const url = new URL(process.env.JLPM_GOOGLE_URL ? `${base('auth')}/auth` : base('auth'))
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: GOOGLE_SCOPES.join(' '),
    // A refresh token, so the connection lasts until it is removed.
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state
  }).toString()
  return url.toString()
}

export async function loadGoogle(db: Db | Tx) {
  const [row] = await db.select().from(integrations).where(eq(integrations.key, 'google')).limit(1)
  const secrets = row?.secretsEnc ? JSON.parse(decryptSecret(row.secretsEnc)) as GoogleSecrets : null
  const parsed = CaptureOptions.safeParse(await getSetting(db, 'time_capture') ?? {})
  return { row: row ?? null, secrets, options: parsed.success ? parsed.data : CaptureOptions.parse({}) }
}

export async function saveGoogle(db: Db | Tx, secrets: GoogleSecrets | null, extra: { accountLabel?: string | null, connectedAt?: Date | null } = {}) {
  const values = { secretsEnc: secrets ? encryptSecret(JSON.stringify(secrets)) : null, updatedAt: new Date(), ...extra }
  await db.insert(integrations).values({ key: 'google', ...values })
    .onConflictDoUpdate({ target: integrations.key, set: values })
}

export async function saveCaptureOptions(db: Db | Tx, options: CaptureOptions) {
  await putSetting(db, 'time_capture', options)
}

export async function forgetGoogle(db: Db | Tx) {
  await db.delete(integrations).where(eq(integrations.key, 'google'))
  await deleteSetting(db, 'time_capture')
}

interface TokenResponse { access_token: string, refresh_token?: string, expires_in: number }

/** Trades an authorization code or a refresh token for an access token. */
export async function googleToken(secrets: GoogleSecrets, grant: { code: string, redirectUri: string } | { refreshToken: string }): Promise<GoogleSecrets> {
  const body = new URLSearchParams({
    client_id: secrets.clientId,
    client_secret: secrets.clientSecret,
    ...('code' in grant
      ? { grant_type: 'authorization_code', code: grant.code, redirect_uri: grant.redirectUri }
      : { grant_type: 'refresh_token', refresh_token: grant.refreshToken })
  })
  let res: Response
  try {
    res = await fetch(`${base('token')}/token`, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(30_000) })
  }
  catch {
    throw fail(502, 'Google could not be reached. Check the internet connection and try again.')
  }
  if (!res.ok) {
    const json = await res.json().catch(() => null) as { error?: string } | null
    // invalid_grant: the refresh token was revoked or has lapsed.
    if (json?.error === 'invalid_grant') throw fail(409, 'Google no longer accepts this connection. Connect again in Settings, Integrations.')
    throw fail(502, `Google refused the sign-in (status ${res.status}). Check the client ID and secret.`)
  }
  const token = await res.json() as TokenResponse
  return {
    ...secrets,
    accessToken: token.access_token,
    refreshToken: token.refresh_token ?? secrets.refreshToken,
    expiresAt: Date.now() + Math.max(0, token.expires_in - 60) * 1000
  }
}

/** Calls one Google read endpoint and returns its JSON. Tests pass a stand-in. */
export type GoogleApi = <T = any>(path: string, query?: Record<string, string | number | boolean | string[] | undefined>, init?: GoogleWrite) => Promise<T>
/** A write (Drive copies and folders, Docs text replacement), or a read whose answer is plain text rather than JSON. */
export interface GoogleWrite { method?: 'POST' | 'PATCH', body?: unknown, text?: boolean }

/**
 * The real API as the connected account, refreshing the access token when it
 * has run out. `path` starts with /gmail/, /calendar/, /drive/ or /forms/
 * (Google Forms, read with the Drive permission).
 */
export function googleApi(db: Db): GoogleApi {
  let secrets: GoogleSecrets | null = null
  return async (path, query = {}, init = {}) => {
    if (!secrets) secrets = (await loadGoogle(db)).secrets
    if (!secrets?.accessToken) throw fail(409, 'Google is not connected. Connect it in Settings, Integrations, Gmail and Calendar.')
    if (secrets.expiresAt && Date.now() >= secrets.expiresAt) {
      if (!secrets.refreshToken) throw fail(409, 'The Google connection has expired. Connect again in Settings, Integrations.')
      secrets = await googleToken(secrets, { refreshToken: secrets.refreshToken })
      await saveGoogle(db, secrets)
    }
    const drive = path.startsWith('/drive/')
    const forms = path.startsWith('/forms/')
    const docs = path.startsWith('/docs/')
    if (forms) path = path.slice('/forms'.length)
    if (docs) path = path.slice('/docs'.length)
    const url = new URL(`${base(path.startsWith('/gmail/') ? 'gmail' : drive ? 'drive' : forms ? 'forms' : docs ? 'docs' : 'calendar')}${path}`)
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined) continue
      for (const one of Array.isArray(v) ? v : [v]) url.searchParams.append(k, String(one))
    }
    for (let attempt = 0; ; attempt++) {
      let res: Response
      try {
        res = await fetch(url, {
          method: init.method ?? 'GET',
          headers: { authorization: `Bearer ${secrets.accessToken}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
          body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
          signal: AbortSignal.timeout(30_000)
        })
      }
      catch {
        throw fail(502, 'Google could not be reached. Check the internet connection and try again.')
      }
      if ((res.status === 429 || (res.status === 503 && !init.method)) && attempt < 3) {
        await new Promise(r => setTimeout(r, (attempt + 1) * 2000))
        continue
      }
      if (res.status === 401) throw fail(409, 'Google no longer accepts this connection. Connect again in Settings, Integrations.')
      if (res.status === 403 && docs) throw fail(409, 'Google refused access to the document. Check that the Google Docs API is turned on for the Google Cloud project and that Drive was ticked when Google was connected.')
      if (res.status === 403 && forms) throw fail(409, 'Google refused access to the form. Check that the Google Forms API is turned on for the Google Cloud project, that Drive was ticked when Google was connected, and that the connected account can open the form.')
      if (res.status === 404 && forms) throw fail(404, 'Google cannot find that form, or the connected account cannot open it.')
      if (res.status === 403 && drive) throw fail(409, 'Google refused access to Drive. Check that the Google Drive API is turned on for the Google Cloud project, then connect again.')
      if (res.status === 403) throw fail(409, 'Google refused access. Check that the Gmail API and Google Calendar API are turned on for the Google Cloud project, then connect again.')
      if (res.status === 404 && drive) throw fail(404, 'Drive says that folder is not there any more, or the connected account cannot see it.')
      if (!res.ok) {
        const why = await res.json().then((j: any) => j?.error?.message as string | undefined).catch(() => undefined)
        throw fail(502, `Google returned an error (status ${res.status})${why ? `: ${String(why).slice(0, 200)}` : ''}`)
      }
      return init.text ? await res.text() : await res.json()
    }
  }
}
