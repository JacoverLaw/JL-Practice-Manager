import { describe, it, expect } from 'vitest'
import { ExpenseInput, TimeEntryInput, TimeEntryUpdate, billableMinutes, formatClock, formatHours, parseDuration, timeValueCents } from '../shared/time'
import { timerSeconds } from '../server/utils/time'

describe('billing increments', () => {
  it('rounds stopwatch time up to the next tenth of an hour', () => {
    expect(billableMinutes(1)).toBe(6)
    expect(billableMinutes(6 * 60)).toBe(6)
    expect(billableMinutes(6 * 60 + 1)).toBe(12)
    expect(billableMinutes(59 * 60)).toBe(60)
    expect(billableMinutes(60 * 60)).toBe(60)
    expect(billableMinutes(61 * 60)).toBe(66)
  })

  it('bills at least one increment for a timer that barely ran', () => {
    expect(billableMinutes(0)).toBe(6)
  })
})

describe('typed durations', () => {
  it('reads decimal hours', () => {
    expect(parseDuration('1.5')).toBe(90)
    expect(parseDuration('.1')).toBe(6)
    expect(parseDuration('2')).toBe(120)
    expect(parseDuration(0.25)).toBe(15)
  })

  it('reads clock style and units', () => {
    expect(parseDuration('1:30')).toBe(90)
    expect(parseDuration('0:06')).toBe(6)
    expect(parseDuration('90m')).toBe(90)
    expect(parseDuration('1h 30m')).toBe(90)
    expect(parseDuration('2h')).toBe(120)
    expect(parseDuration('1.5 hours')).toBe(90)
    expect(parseDuration('45 min')).toBe(45)
  })

  it('rejects what is not a duration', () => {
    for (const bad of ['', 'abc', '-1', '0', '1:75', '25', 'h', '1.5.2', null, undefined]) {
      expect(parseDuration(bad as any), String(bad)).toBeNull()
    }
  })
})

describe('display', () => {
  it('shows hours with as many decimals as needed', () => {
    expect(formatHours(90)).toBe('1.5')
    expect(formatHours(6)).toBe('0.1')
    expect(formatHours(15)).toBe('0.25')
    expect(formatHours(60)).toBe('1.0')
    expect(formatHours(0)).toBe('0.0')
  })

  it('shows a running clock', () => {
    expect(formatClock(3725)).toBe('1:02:05')
    expect(formatClock(0)).toBe('0:00:00')
    expect(formatClock(-5)).toBe('0:00:00')
  })
})

describe('money', () => {
  it('values time in whole cents', () => {
    expect(timeValueCents(90, 42500)).toBe(63750)
    expect(timeValueCents(6, 42500)).toBe(4250)
    expect(timeValueCents(6, 39500)).toBe(3950)
    expect(timeValueCents(60, null)).toBe(0)
  })
})

describe('timers', () => {
  it('adds the stretch in progress to banked time', () => {
    const now = Date.parse('2026-12-01T12:00:00Z')
    expect(timerSeconds({ accumulatedSeconds: 100, startedAt: null }, now)).toBe(100)
    expect(timerSeconds({ accumulatedSeconds: 100, startedAt: new Date(now - 30_000) }, now)).toBe(130)
    // A clock that jumped backwards never takes time away.
    expect(timerSeconds({ accumulatedSeconds: 100, startedAt: new Date(now + 5_000) }, now)).toBe(100)
  })
})

describe('input rules', () => {
  const matterId = '7b0e3a52-5a5b-4c0e-9f43-0d1c5a1b2c3d'

  it('needs a matter and a positive amount of time', () => {
    expect(TimeEntryInput.safeParse({ workedOn: '2026-12-01', minutes: 30 }).success).toBe(false)
    expect(TimeEntryInput.safeParse({ matterId, workedOn: '2026-12-01', minutes: 0 }).success).toBe(false)
    expect(TimeEntryInput.safeParse({ matterId, workedOn: '2026-12-01', minutes: 1441 }).success).toBe(false)
    expect(TimeEntryInput.parse({ matterId, workedOn: '2026-12-01', minutes: 30 })).toMatchObject({ billable: true, description: '' })
  })

  it('leaves the rate alone unless an edit sends one', () => {
    expect('rateCents' in TimeEntryUpdate.parse({ minutes: 12 })).toBe(false)
    expect(TimeEntryUpdate.parse({ rateCents: null }).rateCents).toBeNull()
  })

  it('needs a positive expense amount', () => {
    expect(ExpenseInput.safeParse({ matterId, incurredOn: '2026-12-01', amountCents: 0 }).success).toBe(false)
    expect(ExpenseInput.parse({ matterId, incurredOn: '2026-12-01', amountCents: 35000 })).toMatchObject({ kind: 'hard', billable: true, category: null, vendorId: null })
  })
})

describe('setting the time on a timer', () => {
  it('reads a clock with seconds, a short clock, and the usual durations', async () => {
    const { parseTimerClock } = await import('../shared/time')
    expect(parseTimerClock('1:02:05')).toBe(3725)
    expect(parseTimerClock('0:45')).toBe(45 * 60)
    expect(parseTimerClock('45m')).toBe(45 * 60)
    expect(parseTimerClock('1.5')).toBe(90 * 60)
    expect(parseTimerClock('0:00:00')).toBe(0)
    expect(parseTimerClock('0')).toBe(0)
  })

  it('rejects what is not a time', async () => {
    const { parseTimerClock } = await import('../shared/time')
    for (const bad of ['', 'abc', '1:75:00', '30:00:00', '-5', null]) expect(parseTimerClock(bad as any), String(bad)).toBeNull()
  })
})
