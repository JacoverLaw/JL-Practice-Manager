/** One line per integration on the Integrations overview. */
export interface IntegrationStatus {
  key: 'plaid' | 'confido' | 'bill' | 'wise' | 'google' | 'drive' | 'notion' | 'anthropic' | 'clio'
  /** ok: working · test: working in Sandbox · attention: set up but something needs doing · off: not set up */
  state: 'ok' | 'test' | 'attention' | 'off'
  /** A few words for the badge. */
  label: string
  /** One line on how it stands, e.g. "Chase · 3 accounts · checked 2 hours ago". */
  detail: string
}
