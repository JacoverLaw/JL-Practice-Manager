import { canAccess, type Area } from '#shared/roles'

export interface NavEntry {
  label: string
  icon: string
  to: string
  area: Area
  /** Build phase that delivers this module; shown on the placeholder page. */
  phase?: number
}

const ALL: NavEntry[] = [
  { label: 'Dashboard', icon: 'i-lucide-layout-dashboard', to: '/', area: 'practice' },
  { label: 'Matters', icon: 'i-lucide-briefcase', to: '/matters', area: 'practice' },
  { label: 'Contacts', icon: 'i-lucide-users', to: '/contacts', area: 'practice' },
  { label: 'Time and expenses', icon: 'i-lucide-clock', to: '/time', area: 'practice' },
  { label: 'Billing', icon: 'i-lucide-file-text', to: '/billing', area: 'billing' },
  { label: 'Trust', icon: 'i-lucide-shield', to: '/trust', area: 'trust' },
  { label: 'Accounting', icon: 'i-lucide-landmark', to: '/accounting', area: 'accounting' },
  { label: 'Documents', icon: 'i-lucide-folder', to: '/documents', area: 'practice', phase: 5 },
  { label: 'Reports', icon: 'i-lucide-bar-chart-3', to: '/reports', area: 'reports', phase: 5 },
  { label: 'Packages', icon: 'i-lucide-package', to: '/settings/packages', area: 'practice' },
  { label: 'Invoice settings', icon: 'i-lucide-file-cog', to: '/settings/invoices', area: 'settings' },
  { label: 'Email', icon: 'i-lucide-mail', to: '/settings/email', area: 'settings' },
  { label: 'Integrations', icon: 'i-lucide-plug', to: '/settings/integrations', area: 'settings' },
  { label: 'Audit log', icon: 'i-lucide-scroll-text', to: '/settings/audit', area: 'settings' },
  { label: 'Check against Clio', icon: 'i-lucide-scale', to: '/settings/clio-check', area: 'settings' },
  { label: 'Switch off Clio', icon: 'i-lucide-flag-triangle-right', to: '/settings/switch-off-clio', area: 'settings' },
  { label: 'Start fresh', icon: 'i-lucide-eraser', to: '/settings/start-fresh', area: 'settings' },
  { label: 'Security', icon: 'i-lucide-key-round', to: '/settings/security', area: 'practice' }
]

/** Navigation entries the signed-in user is allowed to open. */
export function useNav() {
  const { user } = useUserSession()
  return computed(() => {
    const role = user.value?.role
    if (!role) return []
    // Everyone manages their own sign-in security, whatever their role.
    return ALL.filter(e => e.to === '/settings/security' || canAccess(role, e.area))
  })
}

export function findNavEntry(path: string) {
  return ALL.find(e => e.to === path)
}
