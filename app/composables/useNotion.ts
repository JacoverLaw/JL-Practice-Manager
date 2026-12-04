import type { MatterNotion } from '#shared/notion'

/**
 * A matter's tasks and notes from Notion. Read after the page is up, so a slow
 * Notion never holds the matter back; `reload` asks Notion again right away.
 */
export function useMatterNotion(matterId: MaybeRefOrGetter<string>) {
  const { data, status, refresh } = useFetch<MatterNotion>(() => `/api/matters/${toValue(matterId)}/notion`, { lazy: true, server: false })
  const reloading = ref(false)
  async function reload() {
    reloading.value = true
    try {
      data.value = await $fetch<MatterNotion>(`/api/matters/${toValue(matterId)}/notion`, { query: { fresh: 1 } })
    }
    catch {
      await refresh()
    }
    finally {
      reloading.value = false
    }
  }
  return { notion: data, loading: computed(() => status.value === 'pending' && !data.value), reloading, reload }
}

const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
/** "Dec 4, 2026" from a Notion date, which may carry a time. */
export const notionDay = (d: string | null) => d ? day.format(new Date(`${d.slice(0, 10)}T00:00:00Z`)) : ''
/** Today in Chicago, where the firm's days start and end. */
export const firmToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date())
