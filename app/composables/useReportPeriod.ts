import { REPORT_PERIODS, periodRange, type ReportPeriod } from '#shared/accounting'

/** A period picker's state: a named period or custom dates, and the range they come to. */
export function useReportPeriod(initial: ReportPeriod = 'this_year') {
  const period = ref<ReportPeriod>(initial)
  const start = periodRange(initial === 'custom' ? 'this_year' : initial, today())
  const customFrom = ref(start.from ?? '')
  const customTo = ref(today())
  const range = computed(() => period.value === 'custom'
    ? { from: customFrom.value || undefined, to: customTo.value || today() }
    : periodRange(period.value, today()))
  return { period, customFrom, customTo, range, periods: [...REPORT_PERIODS] }
}
