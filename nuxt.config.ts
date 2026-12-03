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
    clio: {
      // Clio's US region. Overridable (NUXT_CLIO_BASE_URL) for other regions and for tests.
      baseUrl: 'https://app.clio.com',
      // Must match a Redirect URI on the Clio developer app exactly. Clio accepts
      // only https addresses or http://127.0.0.1 (NUXT_CLIO_REDIRECT_URI).
      redirectUri: 'http://127.0.0.1:3000/api/clio/callback'
    },
    google: {
      // Must be listed under Authorized redirect URIs on the Google OAuth client.
      // Google allows plain http only for local addresses (NUXT_GOOGLE_REDIRECT_URI).
      redirectUri: 'http://127.0.0.1:3000/api/google/callback'
    },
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
