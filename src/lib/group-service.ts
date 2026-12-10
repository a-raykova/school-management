import { prisma } from '@/lib/prisma'
import { fullName, toScheduleEntry } from '@/lib/mappers'
import { scheduleInclude } from '@/lib/db-helpers'
import { dayBefore, firstOccurrenceOnOrAfter } from '@/utils/schedule'
import type { Prisma } from '@/generated/prisma/client'

export type GroupBody = {
  name?: string
  teacherId?: number
  studentCount?: number
  isActive?: boolean
}

type ChangeValue = string | number | null
export type GroupChanges = Record<string, { from: ChangeValue; to: ChangeValue }>

/** checks the fields that were sent; returns an error message or null */
export function validateGroupBody(body: GroupBody, { requireAll }: { requireAll: boolean }): string | null {
  if (requireAll || body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim()) return 'Group name is required'
  }
  if (requireAll || body.teacherId !== undefined) {
    if (!Number.isInteger(body.teacherId) || (body.teacherId as number) <= 0) return 'Teacher is required'
  }
  if (requireAll || body.studentCount !== undefined) {
    if (!Number.isInteger(body.studentCount) || (body.studentCount as number) < 1) {
      return 'Number of children must be a whole number of at least 1'
    }
  }
  if (body.isActive !== undefined && typeof body.isActive !== 'boolean') return 'Invalid status'
  return null
}

/** the teacher must exist, be a TEACHER and be active */
export async function findActiveTeacher(teacherId: number) {
  const teacher = await prisma.user.findFirst({ where: { id: teacherId, role: 'TEACHER' } })
  if (!teacher) return { teacher: null, error: 'Teacher not found' }
  if (!teacher.isActive) return { teacher: null, error: 'This teacher is archived' }
  return { teacher, error: null }
}

export function teacherLabel(t: { firstName: string; lastName: string }) {
  return fullName(t.firstName, t.lastName)
}

export function isUniqueViolation(e: unknown) {
  // P2002 = Prisma's unique constraint violation code — Group.name is @unique
  return !!e && typeof e === 'object' && 'code' in e && e.code === 'P2002'
}

/** true for a real calendar date written as YYYY-MM-DD */
export function isISODate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = new Date(`${v}T00:00:00.000Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

/** 'YYYY-MM-DD' → Date for a @db.Date column */
export function dateOnly(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`)
}

/** "16 Nov 2026" or "16 Nov – 20 Nov 2026" */
export function formatDateRange(startISO: string, endISO: string): string {
  const fmt = (iso: string, withYear: boolean) =>
    dateOnly(iso).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      ...(withYear && { year: 'numeric' }),
      timeZone: 'UTC',
    })
  if (startISO === endISO) return fmt(startISO, true)
  const sameYear = startISO.slice(0, 4) === endISO.slice(0, 4)
  return `${fmt(startISO, !sameYear)} – ${fmt(endISO, true)}`
}

/**
 * Hands every class of the group over to `newTeacherId` starting on `fromISO`,
 * without touching anything before that date (so past worked hours and
 * honorariums stay with the old teacher):
 * - a class that starts on/after the date simply gets the new teacher
 * - a recurring class that already ran is split: the old one ends the day
 *   before, and a copy with the new teacher continues from its next occurrence
 *   (cancelled dates from then on are copied too)
 * - past one-off classes and classes that already ended are left alone
 * Returns how many classes were handed over.
 */
export async function moveGroupClasses(
  tx: Prisma.TransactionClient,
  groupId: number,
  newTeacherId: number,
  fromISO: string,
): Promise<number> {
  const rows = await tx.scheduleEntry.findMany({
    where: { groupId, teacherId: { not: newTeacherId } },
    include: scheduleInclude,
  })

  let moved = 0
  for (const row of rows) {
    const entry = toScheduleEntry(row)
    if (entry.endDate && entry.endDate < fromISO) continue // already finished

    if (entry.anchorDate >= fromISO) {
      await tx.scheduleEntry.update({ where: { id: row.id }, data: { teacherId: newTeacherId } })
      moved++
      continue
    }

    if (entry.recurrence === 'once') continue // one-off in the past

    const nextISO = firstOccurrenceOnOrAfter(entry, fromISO)
    if (!nextISO || (entry.endDate && nextISO > entry.endDate)) continue

    const copy = await tx.scheduleEntry.create({
      data: {
        subject: row.subject,
        weekday: row.weekday,
        startTime: row.startTime,
        endTime: row.endTime,
        duration: row.duration,
        color: row.color,
        recurrence: row.recurrence,
        anchorDate: dateOnly(nextISO),
        endDate: row.endDate,
        isOvertime: row.isOvertime,
        teacherId: newTeacherId,
        roomId: row.roomId,
        groupId: row.groupId,
      },
    })
    const futureExceptions = row.exceptions.filter(
      (e) => e.cancelledDate.toISOString().slice(0, 10) >= fromISO,
    )
    if (futureExceptions.length > 0) {
      await tx.scheduleException.createMany({
        data: futureExceptions.map((e) => ({ scheduleEntryId: copy.id, cancelledDate: e.cancelledDate })),
      })
    }
    await tx.scheduleEntry.update({
      where: { id: row.id },
      data: { endDate: dateOnly(dayBefore(fromISO)) },
    })
    moved++
  }
  return moved
}
