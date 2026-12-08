/**
 * The school's clock. Class times in the database are local wall-clock times
 * (e.g. "09:30" in Bulgaria), but the server may run in UTC. Everything that
 * asks "has this class started yet?" or "what day is it today?" on the server
 * uses this, so the answer is the same as on the school's wall clock.
 */
const SCHOOL_TIMEZONE = process.env.SCHOOL_TIMEZONE || 'Europe/Sofia'

export function schoolNow(at: Date = new Date()): { date: string; minutes: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: SCHOOL_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  )
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`, // YYYY-MM-DD
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  }
}

/** "09:30" → 570 */
export function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}
