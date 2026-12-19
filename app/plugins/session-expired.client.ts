/**
 * Sign-ins last 12 hours. When one runs out with a page still open, the next
 * call to the server is refused with 401, which used to show up as a vague
 * error on whatever was clicked. Instead, this sends the person to the
 * sign-in page and, once they are back in, to the page they were on.
 *
 * It wraps the browser's fetch, which every $fetch and useFetch call goes
 * through, so no page has to handle it.
 */
export default defineNuxtPlugin((nuxtApp) => {
  const { clear } = useUserSession()
  const router = useRouter()
  const nativeFetch = window.fetch.bind(window)
  let redirecting = false

  function apiPath(input: RequestInfo | URL): string | null {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const url = new URL(raw, window.location.origin)
    return url.origin === window.location.origin ? url.pathname : null
  }

  async function toSignIn() {
    if (redirecting) return
    redirecting = true
    try {
      const from = router.currentRoute.value.fullPath
      await clear().catch(() => {})
      await nuxtApp.runWithContext(() => navigateTo({ path: '/login', query: { next: from, expired: '1' } }))
    }
    finally {
      redirecting = false
    }
  }

  window.fetch = async (input, init) => {
    const res = await nativeFetch(input, init)
    if (res.status !== 401) return res
    const path = apiPath(input)
    // Sign-in itself answers 401 for a wrong password or code; that page shows it.
    if (!path?.startsWith('/api/') || path.startsWith('/api/auth/') || path.startsWith('/api/_auth/')) return res
    if (router.currentRoute.value.path === '/login') return res
    await toSignIn()
    // The page that made the call is gone. Leaving the call unsettled keeps its
    // error popup from appearing over the sign-in page.
    return new Promise<Response>(() => {})
  }
})
