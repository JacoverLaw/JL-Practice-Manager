import { canAccess, type Area } from '#shared/roles'

export interface NavEntry {
  label: string
  icon: string
  to: string
  area: Area
  /** Build phase that delivers this module; shown on the placeholder page. */
  phase?: number
  /** Sidebar heading this page sits under. The dashboard stands alone at the top. */
  group?: NavGroup
  /** Settings pages: listed on the Settings page, under this heading, not in the sidebar. */
  section?: SettingsSection
  /** One line shown under the label on the Settings page. */
  description?: string
}

/** The same two groups the dashboard's widgets are sorted into. */
export const NAV_GROUPS = ['Practice', 'Money'] as const
export type NavGroup = (typeof NAV_GROUPS)[number]

export const SETTINGS_SECTIONS = ['Firm and billing', 'Connections', 'Your account', 'Records', 'Moving off Clio'] as const
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

const ALL: NavEntry[] = [
  { label: 'Dashboard', icon: 'i-lucide-layout-dashboard', to: '/', area: 'practice' },
  { label: 'Matters', icon: 'i-lucide-briefcase', to: '/matters', area: 'practice', group: 'Practice' },
  { label: 'Contacts', icon: 'i-lucide-users', to: '/contacts', area: 'practice', group: 'Practice' },
  { label: 'Intake', icon: 'i-lucide-inbox', to: '/intake', area: 'practice', group: 'Practice' },
  { label: 'Time and expenses', icon: 'i-lucide-clock', to: '/time', area: 'practice', group: 'Practice' },
  { label: 'Documents', icon: 'i-lucide-folder', to: '/documents', area: 'practice', group: 'Practice', phase: 5 },
  { label: 'Invoices and Billing', icon: 'i-lucide-file-text', to: '/billing', area: 'billing', group: 'Money' },
  { label: 'Trust', icon: 'i-lucide-shield', to: '/trust', area: 'trust', group: 'Money' },
  { label: 'Accounting', icon: 'i-lucide-landmark', to: '/accounting', area: 'accounting', group: 'Money' },
  { label: 'Reports', icon: 'i-lucide-bar-chart-3', to: '/reports', area: 'reports', group: 'Money' },
  { label: 'Ask your books', icon: 'i-lucide-messages-square', to: '/ask', area: 'reports', group: 'Money' },
  { label: 'Packages', icon: 'i-lucide-package', to: '/settings/packages', area: 'practice', section: 'Firm and billing', description: 'Flat-fee packages you can add to a matter in one step.' },
  { label: 'Billing rates', icon: 'i-lucide-circle-dollar-sign', to: '/settings/rates', area: 'settings', section: 'Firm and billing', description: 'Your standard hourly rate, and the clients and matters billed at a different one.' },
  { label: 'Invoice settings', icon: 'i-lucide-file-cog', to: '/settings/invoices', area: 'settings', section: 'Firm and billing', description: 'Firm details, logo, invoice numbers, layout and wording.' },
  { label: 'Email', icon: 'i-lucide-mail', to: '/settings/email', area: 'settings', section: 'Firm and billing', description: 'The mailbox invoices and reminders go out from, and the message templates.' },
  { label: 'Integrations', icon: 'i-lucide-plug', to: '/settings/integrations', area: 'settings', section: 'Connections', description: 'Bank feed, Confido, BILL, Google, Drive, Notion, Clio and Claude (receipt scanning, Ask your books).' },
  { label: 'Audit log', icon: 'i-lucide-scroll-text', to: '/settings/audit', area: 'settings', section: 'Records', description: 'Every change made in the app, who made it and when.' },
  { label: 'Check against Clio', icon: 'i-lucide-scale', to: '/settings/clio-check', area: 'settings', section: 'Moving off Clio', description: 'Compare totals here with Clio before switching over.' },
  { label: 'Switch off Clio', icon: 'i-lucide-flag-triangle-right', to: '/settings/switch-off-clio', area: 'settings', section: 'Moving off Clio', description: 'The final steps to stop using Clio.' },
  { label: 'Start fresh', icon: 'i-lucide-eraser', to: '/settings/start-fresh', area: 'settings', section: 'Moving off Clio', description: 'Clear test data and keep your users, settings and templates.' },
  { label: 'Security', icon: 'i-lucide-key-round', to: '/settings/security', area: 'practice', section: 'Your account', description: 'Password and two-step sign-in.' }
]

/** Navigation entries the signed-in user is allowed to open. */
export function useNav() {
  const { user } = useUserSession()
  return computed(() => {
    const role = user.value?.role
    if (!role) return []
    // Everyone has a dashboard (showing only the widgets their role may see)
    // and manages their own sign-in security, whatever their role.
    return ALL.filter(e => e.to === '/' || e.to === '/settings/security' || canAccess(role, e.area))
  })
}

/** The settings pages the signed-in user may open, grouped under their headings. */
export function useSettingsNav() {
  const nav = useNav()
  return computed(() => SETTINGS_SECTIONS
    .map(section => ({ section, items: nav.value.filter(e => e.section === section) }))
    .filter(g => g.items.length))
}

export function findNavEntry(path: string) {
  return ALL.find(e => e.to === path)
}
