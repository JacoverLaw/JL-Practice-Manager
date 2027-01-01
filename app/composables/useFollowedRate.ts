import { formatCents, type RateSource } from '#shared/practice'

/** What an hourly rate left blank will be: the client's rate, or the firm's standard one. */
export function useFollowedRate(clientId: MaybeRefOrGetter<string | undefined>) {
  const query = computed(() => ({ clientId: toValue(clientId) || undefined }))
  const { data } = useFetch<{ standardCents: number | null, followed: { cents: number | null, from: RateSource | null } }>('/api/rates', { query, lazy: true, server: false })
  const followed = computed(() => data.value?.followed)
  return {
    placeholder: computed(() => followed.value?.cents == null ? '0.00' : (followed.value.cents / 100).toFixed(2)),
    help: computed(() => followed.value?.cents == null
      ? undefined
      : `Leave blank for ${followed.value.from === 'client' ? "the client's rate" : 'your standard rate'}, ${formatCents(followed.value.cents)}.`)
  }
}
