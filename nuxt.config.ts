export default defineNuxtConfig({
  compatibilityDate: '2026-11-01',
  modules: ['@nuxt/ui', 'nuxt-auth-utils'],
  css: ['~/assets/css/main.css'],
  ssr: false,
  ui: { fonts: false },
  // Icons are bundled with the app, so nothing is fetched from an icon service.
  icon: { provider: 'server', serverBundle: 'local', clientBundle: { scan: true }, fallbackToApi: false },
  devtools: { enabled: false },
  runtimeConfig: {
    databaseUrl: process.env.DATABASE_URL || '',
    secretsKey: '',
    session: {
      maxAge: 60 * 60 * 12,
      // `secure` can be turned off with NUXT_SESSION_COOKIE_SECURE=false when the
      // app is served over plain http on a trusted network. See docs/DEPLOY.md.
      cookie: { sameSite: 'lax', httpOnly: true, secure: true }
    }
  },
  app: {
    head: {
      title: 'JL Practice Manager',
      meta: [{ name: 'robots', content: 'noindex, nofollow' }]
    }
  },
  typescript: { strict: true }
})
