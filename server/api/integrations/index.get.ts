import { desc, isNotNull, or } from 'drizzle-orm'
import { clioImports, contacts, matters, plaidAccounts } from '../../db/schema'
import type { IntegrationStatus } from '#shared/integrations'

/** How each integration stands, for the overview list. Never returns keys or tokens. */
export default defineEventHandler(async (event): Promise<IntegrationStatus[]> => {
  await requireArea(event, 'settings')
  const db = useDb()
  const ago = (at: Date | string | null) => {
    if (!at) return 'not checked yet'
    const mins = Math.round((Date.now() - new Date(at).getTime()) / 60_000)
    if (mins < 2) return 'checked just now'
    if (mins < 90) return `checked ${mins} minutes ago`
    if (mins < 36 * 60) return `checked ${Math.round(mins / 60)} hours ago`
    return `checked ${Math.round(mins / 1440)} days ago`
  }

  // Bank feed
  const plaid = await loadPlaid(db)
  const connections = plaid.keys ? await listConnections(db) : []
  const tied = plaid.keys ? await db.$count(plaidAccounts, isNotNull(plaidAccounts.bankAccountId)) : 0
  const wrongMode = connections.find(c => c.environment !== plaid.settings.environment)
  const broken = connections.find(c => c.status !== 'ok')
  const lastSync = connections.map(c => c.lastSyncedAt).filter(Boolean).sort().at(0) ?? null
  const plaidStatus: IntegrationStatus = !plaid.keys
    ? { key: 'plaid', state: 'off', label: 'Not set up', detail: 'Bring Chase transactions in by themselves' }
    : wrongMode
      ? { key: 'plaid', state: 'attention', label: 'Connect again', detail: `${wrongMode.institutionName} was connected in ${wrongMode.environment === 'sandbox' ? 'Sandbox' : 'the other mode'}; disconnect it and connect again` }
      : broken
      ? { key: 'plaid', state: 'attention', label: broken.status === 'login_required' ? 'Sign in again' : 'Check failed', detail: broken.status === 'login_required' ? `${broken.institutionName} wants you to sign in again` : `${broken.institutionName}: last check failed` }
      : !connections.length
          ? { key: 'plaid', state: 'attention', label: 'Connect the bank', detail: 'Keys saved; no bank connected yet' }
          : !tied
              ? { key: 'plaid', state: 'attention', label: 'Choose accounts', detail: `${connections.map(c => c.institutionName).join(', ')} connected; no account feeds the Bank tab yet` }
              : { key: 'plaid', state: plaid.settings.environment === 'sandbox' ? 'test' : 'ok', label: plaid.settings.environment === 'sandbox' ? 'Sandbox' : 'Bringing in', detail: `${connections.map(c => c.institutionName).join(', ')} · ${tied} account${tied === 1 ? '' : 's'} · ${ago(lastSync)}` }

  // Online payments
  const confido = await loadConfido(db)
  const confidoStatus: IntegrationStatus = !confido.apiKey
    ? { key: 'confido', state: 'off', label: 'Not set up', detail: 'Let clients pay invoices online by card or bank transfer' }
    : !confidoReady(confido)
        ? { key: 'confido', state: 'attention', label: 'Choose an account', detail: 'Choose the account invoice payments go into' }
        : { key: 'confido', state: confido.settings.environment === 'sandbox' ? 'test' : 'ok', label: confido.settings.environment === 'sandbox' ? 'Sandbox' : 'Taking payments', detail: confido.accountLabel ? `Connected as ${confido.accountLabel}` : 'Connected' }

  // Vendor payments
  const bill = await loadBillCom(db)
  const billStatus: IntegrationStatus = !bill.secrets
    ? { key: 'bill', state: 'off', label: 'Not set up', detail: 'Pay vendor bills by ACH, check or wire' }
    : !billComReady(bill)
        ? { key: 'bill', state: 'attention', label: 'Choose accounts', detail: 'Choose the account BILL pays from' }
        : { key: 'bill', state: bill.settings.environment === 'sandbox' ? 'test' : 'ok', label: bill.settings.environment === 'sandbox' ? 'Sandbox' : 'Ready to pay', detail: `${bill.accountLabel ? `Connected as ${bill.accountLabel}` : 'Connected'}${trustedUntil(bill) ? '' : ' · text code needed before paying'}` }

  // International vendor payments
  const wise = await loadWise(db)
  const wiseStatus: IntegrationStatus = !wise.secrets
    ? { key: 'wise', state: 'off', label: 'Not set up', detail: 'Pay foreign vendors in USD or their own currency from a Wise balance' }
    : !wiseReady(wise)
        ? { key: 'wise', state: 'attention', label: 'Finish setup', detail: 'Choose the Wise business profile' }
        : { key: 'wise', state: wise.settings.environment === 'sandbox' ? 'test' : 'ok', label: wise.settings.environment === 'sandbox' ? 'Sandbox' : 'Ready to pay', detail: wise.accountLabel ? `Connected as ${wise.accountLabel}` : 'Connected' }

  // Gmail and Calendar
  const google = await loadGoogle(db)
  const googleStatus: IntegrationStatus = !google.secrets?.clientId
    ? { key: 'google', state: 'off', label: 'Not set up', detail: 'Draft time entries from sent email and meetings' }
    : !google.secrets.refreshToken
        ? { key: 'google', state: 'attention', label: 'Not connected', detail: 'Client ID saved; connect from the Mini' }
        : { key: 'google', state: 'ok', label: 'Connected', detail: `${google.row?.accountLabel ?? 'Connected'} · read only when you capture time` }

  // Client folders
  const drive = await loadDriveSettings(db)
  const driveTied = googleHasDrive(google.secrets) && drive.rootId
    ? { clients: await db.$count(contacts, isNotNull(contacts.driveFolderId)), matters: await db.$count(matters, isNotNull(matters.driveFolderId)) }
    : null
  const driveStatus: IntegrationStatus = !google.secrets?.refreshToken
    ? { key: 'drive', state: 'off', label: 'Not set up', detail: 'Tie each client and matter to its Drive folder; connect Google first' }
    : !googleHasDrive(google.secrets)
        ? { key: 'drive', state: 'attention', label: 'Allow Drive', detail: 'Connect Google again on the Mini and leave Drive ticked' }
        : !drive.rootId
            ? { key: 'drive', state: 'attention', label: 'Choose folder', detail: 'Choose the Drive folder that holds the client folders' }
            : !driveTied!.clients && !driveTied!.matters
                ? { key: 'drive', state: 'attention', label: 'Match folders', detail: `${drive.rootName ?? 'Folder chosen'}; no client or matter tied yet` }
                : { key: 'drive', state: 'ok', label: 'Connected', detail: `${drive.rootName ?? 'Drive'} · ${driveTied!.clients} client${driveTied!.clients === 1 ? '' : 's'}, ${driveTied!.matters} matter${driveTied!.matters === 1 ? '' : 's'} tied · read only` }

  // Notes and tasks
  const notion = await loadNotion(db)
  const linked = notion.token ? await db.$count(matters, or(isNotNull(matters.notionPageId), isNotNull(matters.notionTag), isNotNull(matters.notionName))) : 0
  const notionStatus: IntegrationStatus = !notion.token
    ? { key: 'notion', state: 'off', label: 'Not set up', detail: 'Show each matter\'s notes and open tasks from Notion' }
    : !notionReady(notion)
        ? { key: 'notion', state: 'attention', label: 'Choose databases', detail: 'Choose the Client Hub and the task list' }
        : !linked
            ? { key: 'notion', state: 'attention', label: 'Match matters', detail: 'Connected; no matter is tied to a Notion page or tag yet' }
            : { key: 'notion', state: 'ok', label: 'Connected', detail: `${notion.accountLabel ?? 'Connected'} · ${linked} matter${linked === 1 ? '' : 's'} tied · read only` }

  // Clio
  const { row, secrets } = await loadClio()
  const [lastImport] = await db.select({ at: clioImports.at }).from(clioImports).orderBy(desc(clioImports.at)).limit(1)
  const day = (d: Date) => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'America/Chicago' }).format(d)
  const clioStatus: IntegrationStatus = !secrets?.clientId
    ? { key: 'clio', state: 'off', label: 'Not set up', detail: 'Copy contacts, matters, time and trust out of Clio' }
    : !secrets.accessToken
        ? { key: 'clio', state: 'attention', label: 'Not connected', detail: 'Keys saved; connect from the Mini' }
        : { key: 'clio', state: 'ok', label: 'Connected', detail: `${row?.accountLabel ? `Signed in as ${row.accountLabel}` : 'Signed in'}${lastImport ? ` · last copied ${day(lastImport.at)}` : ' · nothing copied yet'}` }

  // Receipt scanning
  const scanner = await loadScanner(db)
  const scannerStatus: IntegrationStatus = !scanner.apiKey
    ? { key: 'anthropic', state: 'off', label: 'Not set up', detail: 'Fill in expenses from receipts, and ask questions about the books' }
    : { key: 'anthropic', state: 'ok', label: 'Ready', detail: 'Used only when you press Scan or ask a question' }

  return [plaidStatus, confidoStatus, billStatus, wiseStatus, googleStatus, driveStatus, notionStatus, scannerStatus, clioStatus]
})
