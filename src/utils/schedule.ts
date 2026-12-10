import { ALL_DAYS } from "@/constants"
import { ScheduleEntry } from "@/types"
import { toISO } from "./date"

export function getWeekStart(date: Date): Date {
  const d = new Date(date)
  const day = d.getDay()
  const diff = day === 0 ? -6 : 1 - day
  d.setDate(d.getDate() + diff)
  d.setHours(0, 0, 0, 0)
  return d
}

export function addDays(date: Date, n: number): Date {
  const d = new Date(date)
  d.setDate(d.getDate() + n)
  return d
}

export function addWeeks(date: Date, n: number): Date {
  return addDays(date, n * 7)
}

export function dateForDayInWeek(weekStart: Date, dayName: string): Date {
  return addDays(weekStart, ALL_DAYS.indexOf(dayName))
}

export function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth()    === b.getMonth()    &&
    a.getDate()     === b.getDate()
  )
}

export function getMonthTabs(today: Date): Date[] {
  return Array.from({ length: 12 }, (_, i) =>
    new Date(today.getFullYear(), today.getMonth() + i, 1)
  )
}

export function entryOccursInWeek(entry: ScheduleEntry, weekStart: Date): boolean {
  const weekEnd = addDays(weekStart, 6)
  const anchor  = new Date(entry.anchorDate)
  anchor.setHours(0, 0, 0, 0)
  const dayDate = dateForDayInWeek(weekStart, entry.day)

  if (dayDate < anchor) return false
  if (dayDate < weekStart || dayDate > weekEnd) return false
  if (entry.endDate && toISO(dayDate) > entry.endDate) return false
  if (entry.exceptions?.includes(toISO(dayDate))) return false

  if (entry.recurrence === 'once') {
    return getWeekStart(anchor).getTime() === weekStart.getTime()
  }
  if (entry.recurrence === 'weekly') return true
  if (entry.recurrence === 'biweekly') {
    const diffWeeks = Math.round(
      (weekStart.getTime() - getWeekStart(anchor).getTime()) / (7 * 24 * 60 * 60 * 1000)
    )
    return diffWeeks % 2 === 0
  }
  if (entry.recurrence === 'monthly') {
    return Math.floor((anchor.getDate() - 1) / 7) === Math.floor((dayDate.getDate() - 1) / 7)
  }
  return false
}

/**
 * Who actually teaches this class on `date`: the substitute if the class's group
 * has a substitution covering that day, otherwise the class's own teacher.
 */
export function teacherOn(entry: ScheduleEntry, date: Date): string {
  const iso = toISO(date)
  const sub = entry.substitutions?.find(s => s.from <= iso && iso <= s.to)
  return sub?.teacher ?? entry.teacher
}

/** the substitution (if any) covering this class on `date` */
export function substitutionOn(entry: ScheduleEntry, date: Date) {
  const iso = toISO(date)
  return entry.substitutions?.find(s => s.from <= iso && iso <= s.to) ?? null
}

/** 'YYYY-MM-DD' → local Date at midnight */
export function parseISODate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d)
}

/**
 * First date on or after `fromISO` on which the class would occur, following its
 * recurrence (cancelled dates are ignored). Returns an ISO date or null if the
 * class never occurs again (one-off in the past, or past its end date).
 */
export function firstOccurrenceOnOrAfter(entry: ScheduleEntry, fromISO: string): string | null {
  const plain: ScheduleEntry = { ...entry, exceptions: [] }
  let week = getWeekStart(parseISODate(fromISO))
  // monthly classes can skip up to ~5 weeks; a year is plenty
  for (let i = 0; i < 60; i++) {
    if (entryOccursInWeek(plain, week)) {
      const iso = toISO(dateForDayInWeek(week, entry.day))
      if (iso >= fromISO) return iso
    }
    week = addWeeks(week, 1)
  }
  return null
}

/** ISO date of the day before `iso` */
export function dayBefore(iso: string): string {
  return toISO(addDays(parseISODate(iso), -1))
}
