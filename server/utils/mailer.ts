import nodemailer from 'nodemailer'
import type { EmailSettings } from '#shared/invoiceSettings'
import { loadEmailSettings, loadSmtpPassword } from './settings'

type Db = ReturnType<typeof import('./db').createDb>

export interface OutgoingMail {
  to: string[]
  cc?: string[]
  subject: string
  text: string
  attachments?: { filename: string, content: Buffer, contentType: string }[]
}
export type SendFn = (mail: OutgoingMail) => Promise<void>

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
/** The plain message as simple HTML, so mail programs wrap it instead of showing hard line ends. */
export const textToHtml = (text: string) =>
  `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#111">${text.split(/\n{2,}/).map(p => `<p style="margin:0 0 14px">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('')}</div>`

export function emailReady(s: EmailSettings) {
  return !!(s.host && s.fromAddress)
}

export function buildTransport(s: EmailSettings, password: string | null) {
  return nodemailer.createTransport({
    host: s.host,
    port: s.port,
    secure: s.security === 'tls',
    requireTLS: s.security === 'starttls',
    ignoreTLS: s.security === 'none',
    auth: s.username ? { user: s.username, pass: password ?? '' } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000
  })
}

/** A plain reason a send failed, without server chatter that could echo a password. */
export function mailError(e: any): string {
  const code = e?.code as string | undefined
  if (code === 'EAUTH') return 'The mail server refused the username or password.'
  if (code === 'ECONNECTION' || code === 'ESOCKET' || code === 'ETIMEDOUT' || code === 'EDNS' || code === 'ECONNREFUSED') return 'Could not reach the mail server. Check the server name, port and security setting.'
  const refused = Array.isArray(e?.rejected) ? e.rejected.filter((a: unknown) => typeof a === 'string') : []
  if (refused.length) return `The mail server refused ${refused.join(', ')}.`
  if (code === 'EENVELOPE') return 'The mail server refused one of the addresses.'
  const response = typeof e?.response === 'string' ? e.response.slice(0, 200) : ''
  return response ? `The mail server answered: ${response}` : 'The message could not be sent.'
}

/** A sender built from the saved email settings. Throws a readable error when they are incomplete. */
export async function mailSender(db: Db): Promise<SendFn> {
  const s = await loadEmailSettings(db)
  if (!emailReady(s)) throw Object.assign(new Error('Email is not set up yet. Fill in Settings, Email first.'), { statusCode: 409 })
  const transport = buildTransport(s, await loadSmtpPassword(db))
  const from = s.fromName ? { name: s.fromName, address: s.fromAddress } : s.fromAddress
  return async (mail) => {
    const info = await transport.sendMail({
      from,
      to: mail.to,
      cc: mail.cc?.length ? mail.cc : undefined,
      bcc: s.bccSelf ? s.fromAddress : undefined,
      replyTo: s.replyTo || undefined,
      subject: mail.subject,
      text: mail.text,
      html: textToHtml(mail.text),
      attachments: mail.attachments
    })
    // A server can take the hidden copy yet refuse the client's address; that is not a successful send.
    const refused = (info.rejected ?? []).map(r => typeof r === 'string' ? r : (r as { address: string }).address)
    if (refused.length) throw Object.assign(new Error('Recipient refused'), { code: 'EENVELOPE', rejected: refused })
  }
}
