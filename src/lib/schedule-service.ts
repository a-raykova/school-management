import { prisma } from '@/lib/prisma'
import { findGroupById, findRoomByName, findTeacherByFullName, scheduleInclude } from '@/lib/db-helpers'
import { roomFitsGroup } from '@/lib/capacity'
import {
  type ScheduleCreateInput,
  UI_DAY_TO_WEEKDAY,
  UI_RECURRENCE_TO_PRISMA,
  toScheduleEntry,
  fullName,
} from '@/lib/mappers'
import type { ScheduleEntry } from '@/types'
import type { Weekday } from '@/generated/prisma/client'
import {
  addDays,
  addWeeks,
  dateForDayInWeek,
  dayBefore,
  entryOccursInWeek,
  firstOccurrenceOnOrAfter,
  getWeekStart,
  parseISODate,
} from '@/utils/schedule'
import { toISO } from '@/utils/date'
import { ALL_DAYS } from '@/constants'
import { schoolNow, timeToMinutes } from '@/lib/school-time'

/** error with an HTTP status, so the routes can answer 400/403/409 instead of a generic 404 */
export class ScheduleError extends Error {
  constructor(message: string, public status: number) {
    super(message)
  }
}

export type ScheduleActor = { id: number; role: 'ADMIN' | 'TEACHER' }

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** teachers can't touch a class from 5 minutes before it starts (same as the UI) */
const EDIT_LOCK_MINUTES = 5

/**
 * Checks the times/dates sent by the browser and works out the duration on the
 * server. The duration is never taken from the request: it drives worked hours
 * and honorariums, so a tampered request could otherwise inflate them.
 */
export function sanitizeScheduleInput(input: ScheduleCreateInput): ScheduleCreateInput {
  if (!ALL_DAYS.includes(input.day)) throw new ScheduleError('Invalid day', 400)
  if (!TIME_RE.test(input.start ?? '') || !TIME_RE.test(input.end ?? '')) {
    throw new ScheduleError('Invalid start or end time', 400)
  }
  const minutes = timeToMinutes(input.end) - timeToMinutes(input.start)
  if (minutes <= 0) throw new ScheduleError('The end time must be after the start time', 400)
  if (!(input.recurrence in UI_RECURRENCE_TO_PRISMA)) throw new ScheduleError('Invalid repeat option', 400)
  if (!ISO_DATE_RE.test(input.anchorDate ?? '') || Number.isNaN(Date.parse(input.anchorDate))) {
    throw new ScheduleError('Invalid date', 400)
  }
  return { ...input, duration: Math.round((minutes / 60) * 100) / 100 }
}

/**
 * Has this class already taken place at least once (or is it about to start
 * within the lock window)? Uses the school's clock.
 */
export function classHasStarted(entry: ScheduleEntry, now = schoolNow()): boolean {
  const first = firstOccurrenceOnOrAfter(entry, entry.anchorDate)
  if (!first) return entry.anchorDate < now.date
  if (first < now.date) return true
  return first === now.date && timeToMinutes(entry.start) - EDIT_LOCK_MINUTES <= now.minutes
}

/** Is today's occurrence of this class (if any) within the lock window or over? */
export function todaysOccurrenceLocked(entry: ScheduleEntry, now = schoolNow()): boolean {
  const today = parseISODate(now.date)
  const occursToday =
    entry.day === ALL_DAYS[(today.getDay() + 6) % 7] && entryOccursInWeek(entry, getWeekStart(today))
  return occursToday && timeToMinutes(entry.start) - EDIT_LOCK_MINUTES <= now.minutes
}

/**
 * Deleting a class that already took place would wipe its past worked hours, so
 * instead it is ended: no more occurrences from today on (today's stays if it
 * already started). A class that never happened is really deleted.
 * Returns 'ended' or 'deleted'.
 */
export async function deleteOrEndScheduleEntry(entry: ScheduleEntry): Promise<'ended' | 'deleted'> {
  const now = schoolNow()
  if (!classHasStarted(entry, now)) {
    await prisma.scheduleEntry.delete({ where: { id: entry.id } })
    return 'deleted'
  }
  const lastDay = todaysOccurrenceLocked(entry, now) ? now.date : dayBefore(now.date)
  await prisma.scheduleEntry.update({
    where: { id: entry.id },
    data: { endDate: new Date(`${lastDay}T00:00:00.000Z`) },
  })
  return 'ended'
}

type ResolveOptions = {
  actor: ScheduleActor
  /** groupId the entry had before this edit (undefined when creating) */
  previousGroupId?: number | null
  /** teacher the entry had before this edit (undefined when creating) */
  previousTeacherId?: number
}

export async function resolveScheduleRelations(input: ScheduleCreateInput, opts: ResolveOptions) {
  const room = await findRoomByName(input.room)
  if (!room) {
    throw new ScheduleError(`Room not found: ${input.room}`, 404)
  }

  const weekday = UI_DAY_TO_WEEKDAY[input.day]
  if (!weekday) {
    throw new ScheduleError(`Invalid day: ${input.day}`, 400)
  }

  // ── old class created before groups existed, edited without picking a group ──
  // allowed only when editing such a class; new classes always need a group
  if (input.groupId == null) {
    const isLegacyEdit = opts.previousGroupId === null
    if (!isLegacyEdit) throw new ScheduleError('Please choose a group', 400)

    const teacher = await findTeacherByFullName(input.teacher)
    if (!teacher) throw new ScheduleError(`Teacher not found: ${input.teacher}`, 404)
    return { teacher, room, weekday, group: null, subject: input.subject }
  }

  // ── group class: the group decides the teacher and the subject ──
  const group = await findGroupById(input.groupId)
  if (!group) throw new ScheduleError('Group not found', 404)

  // an archived group can stay on classes that already use it, but can't be picked for new ones
  if (!group.isActive && group.id !== opts.previousGroupId) {
    throw new ScheduleError(`Group "${group.name}" is archived`, 400)
  }

  // editing a class without changing its group keeps the class's own teacher:
  // after a group changes teacher, its earlier classes stay with the old one
  // (so their worked hours don't move)
  const keepsTeacher = opts.previousTeacherId !== undefined && group.id === opts.previousGroupId
  const teacherId = keepsTeacher ? opts.previousTeacherId! : group.teacherId

  if (opts.actor.role !== 'ADMIN' && teacherId !== opts.actor.id) {
    throw new ScheduleError('You can only schedule your own groups', 403)
  }

  if (!roomFitsGroup(room.capacity, group.studentCount)) {
    throw new ScheduleError(
      `"${room.name}" fits ${room.capacity} children, but group "${group.name}" has ${group.studentCount}`,
      400,
    )
  }

  const teacher = await prisma.user.findUnique({ where: { id: teacherId } })
  if (!teacher) throw new ScheduleError('Group teacher not found', 404)

  return { teacher, room, weekday, group, subject: group.name }
}

const CONFLICT_HORIZON_WEEKS = 52

// same start-of-week calculation entryOccursInWeek uses internally for anchors
function anchorWeekStart(anchorDate: string): Date {
  const d = new Date(anchorDate)
  d.setHours(0, 0, 0, 0)
  return getWeekStart(d)
}

async function assertNoRoomConflict(
  roomId: number,
  weekday: Weekday,
  input: ScheduleCreateInput,
  excludeEntryId?: number,
) {
  // Step 1: cheap database filter. Same room, same weekday, overlapping times.
  const rows = await prisma.scheduleEntry.findMany({
    where: {
      roomId,
      weekday,
      id: excludeEntryId ? { not: excludeEntryId } : undefined,
      startTime: { lt: input.end },
      endTime: { gt: input.start },
    },
    include: scheduleInclude,
  })
  if (rows.length === 0) return

  // Step 2: recurrence-aware check. It's only a real conflict if both
  // classes actually occur in the same week.
  const candidate: ScheduleEntry = { id: -1, ...input, exceptions: [] }
  const candidateStart = anchorWeekStart(candidate.anchorDate)
  let earliest: { week: Date; existing: ScheduleEntry } | null = null

  for (const row of rows) {
    const existing = toScheduleEntry(row)

    // neither class occurs before its own anchor date, so start from the later one
    const existingStart = anchorWeekStart(existing.anchorDate)
    const firstWeek = existingStart > candidateStart ? existingStart : candidateStart

    for (let i = 0; i < CONFLICT_HORIZON_WEEKS; i++) {
      const week = addWeeks(firstWeek, i)
      if (earliest && week >= earliest.week) break // can't beat the clash we already have
      if (entryOccursInWeek(existing, week) && entryOccursInWeek(candidate, week)) {
        earliest = { week, existing }
        break
      }
    }
  }

  if (earliest) {
    const clashDate = dateForDayInWeek(earliest.week, earliest.existing.day).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    })
    throw new ScheduleError(
      `Room is already booked for "${earliest.existing.subject}" from ${earliest.existing.start} to ${earliest.existing.end} on ${clashDate}`,
      409,
    )
  }
}

const formatClashDate = (d: Date) =>
  d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })

/**
 * A teacher can't be in two classes at the same time. Throws a 409 if the
 * teacher of the new/edited class already teaches another class that overlaps
 * it on any date (recurrence, cancelled dates and end dates are respected).
 */
async function assertNoTeacherConflict(
  teacherId: number,
  teacherName: string,
  weekday: Weekday,
  input: ScheduleCreateInput,
  excludeEntryId?: number,
) {
  // Step 1: cheap database filter. Same teacher, same weekday, overlapping times (any room).
  const rows = await prisma.scheduleEntry.findMany({
    where: {
      teacherId,
      weekday,
      id: excludeEntryId ? { not: excludeEntryId } : undefined,
      startTime: { lt: input.end },
      endTime: { gt: input.start },
    },
    include: scheduleInclude,
  })
  if (rows.length === 0) return

  // Step 2: find the first date on which both classes actually happen
  const candidate: ScheduleEntry = {
    id: -1,
    ...input,
    teacher: teacherName,
    exceptions: [],
  }
  const candidateStart = anchorWeekStart(candidate.anchorDate)
  let earliest: { date: Date; existing: ScheduleEntry; who: string } | null = null

  for (const row of rows) {
    const existing = toScheduleEntry(row)
    const existingStart = anchorWeekStart(existing.anchorDate)
    const firstWeek = existingStart > candidateStart ? existingStart : candidateStart

    for (let i = 0; i < CONFLICT_HORIZON_WEEKS; i++) {
      const week = addWeeks(firstWeek, i)
      if (earliest && week >= getWeekStart(earliest.date)) break
      if (!entryOccursInWeek(existing, week) || !entryOccursInWeek(candidate, week)) continue
      earliest = { date: dateForDayInWeek(week, existing.day), existing, who: teacherName }
      break
    }
  }

  if (earliest) {
    throw new ScheduleError(
      `${earliest.who} already has a class ("${earliest.existing.subject}") from ${earliest.existing.start} to ${earliest.existing.end} on ${formatClashDate(earliest.date)}`,
      409,
    )
  }
}

/** checks everything about a new class and returns the row to insert (doesn't save) */
async function prepareNewScheduleEntry(rawInput: ScheduleCreateInput, actor: ScheduleActor) {
  const input = sanitizeScheduleInput(rawInput)
  // teachers can't add classes in the past (they would count as worked hours)
  if (actor.role !== 'ADMIN' && input.anchorDate < schoolNow().date) {
    throw new ScheduleError('A new class cannot start in the past', 400)
  }
  const { teacher, room, weekday, group, subject } = await resolveScheduleRelations(input, { actor })
  // new classes never have an end date
  await assertNoRoomConflict(room.id, weekday, { ...input, subject, endDate: null })
  await assertNoTeacherConflict(
    teacher.id,
    fullName(teacher.firstName, teacher.lastName),
    weekday,
    { ...input, subject, endDate: null },
  )
  return {
    subject,
    groupId: group?.id ?? null,
    weekday,
    startTime: input.start,
    endTime: input.end,
    duration: input.duration,
    color: input.color ?? null,
    recurrence: UI_RECURRENCE_TO_PRISMA[input.recurrence],
    anchorDate: new Date(`${input.anchorDate}T00:00:00.000Z`),
    teacherId: teacher.id,
    roomId: room.id,
    // overtime is paid as honorarium, so only an admin can mark it
    isOvertime: actor.role === 'ADMIN' ? (input.isOvertime ?? false) : false,
  }
}

export async function createScheduleEntry(
  input: ScheduleCreateInput,
  actor: ScheduleActor,
): Promise<ScheduleEntry> {
  const data = await prepareNewScheduleEntry(input, actor)
  const row = await prisma.scheduleEntry.create({ data, include: scheduleInclude })
  return toScheduleEntry(row)
}

/**
 * The same class on several days at once (e.g. Monday + Wednesday).
 * All days are checked first; if any day clashes nothing is saved.
 */
export async function createScheduleEntries(
  inputs: ScheduleCreateInput[],
  actor: ScheduleActor,
): Promise<ScheduleEntry[]> {
  const rows = []
  for (const input of inputs) {
    try {
      rows.push(await prepareNewScheduleEntry(input, actor))
    } catch (e) {
      // say which day failed
      if (e instanceof ScheduleError && inputs.length > 1) {
        throw new ScheduleError(`${input.day}: ${e.message}`, e.status)
      }
      throw e
    }
  }
  const created = await prisma.$transaction(
    rows.map((data) => prisma.scheduleEntry.create({ data, include: scheduleInclude })),
  )
  return created.map(toScheduleEntry)
}

export async function updateScheduleEntry(
  id: number,
  rawInput: ScheduleCreateInput,
  actor: ScheduleActor,
  previousGroupId: number | null,
): Promise<ScheduleEntry> {
  const input = sanitizeScheduleInput(rawInput)
  const currentRow = await prisma.scheduleEntry.findUnique({ where: { id }, include: scheduleInclude })
  if (!currentRow) throw new ScheduleError('Schedule entry not found', 404)
  const current = { teacherId: currentRow.teacherId, endDate: currentRow.endDate, isOvertime: currentRow.isOvertime }

  if (actor.role !== 'ADMIN') {
    const existing = toScheduleEntry(currentRow)
    if (todaysOccurrenceLocked(existing)) {
      throw new ScheduleError('This class starts in less than 5 minutes or is in progress — it can no longer be changed', 403)
    }
    // once a class took place, changing its day/time/repeat would rewrite past
    // worked hours — only the room may still be changed by a teacher
    const timingChanged =
      input.day !== existing.day ||
      input.start !== existing.start ||
      input.end !== existing.end ||
      input.recurrence !== existing.recurrence ||
      input.anchorDate !== existing.anchorDate ||
      (input.groupId ?? null) !== existing.groupId
    if (timingChanged && classHasStarted(existing)) {
      throw new ScheduleError('This class has already taken place. Ask an admin to change its day, time or group.', 403)
    }
  }

  const { teacher, room, weekday, group, subject } = await resolveScheduleRelations(input, {
    actor,
    previousGroupId,
    previousTeacherId: current.teacherId,
  })
  // the end date is never edited here (it's only set when a group's classes are
  // handed to a new teacher), but the conflict check has to respect it
  await assertNoRoomConflict(
    room.id,
    weekday,
    { ...input, subject, endDate: current.endDate ? current.endDate.toISOString().slice(0, 10) : null },
    id,
  )
  await assertNoTeacherConflict(
    teacher.id,
    fullName(teacher.firstName, teacher.lastName),
    weekday,
    { ...input, subject, endDate: current.endDate ? current.endDate.toISOString().slice(0, 10) : null },
    id,
  )

  const row = await prisma.scheduleEntry.update({
    where: { id },
    data: {
      subject,
      groupId: group?.id ?? null,
      weekday,
      startTime: input.start,
      endTime: input.end,
      duration: input.duration,
      color: input.color ?? null,
      recurrence: UI_RECURRENCE_TO_PRISMA[input.recurrence],
      anchorDate: new Date(`${input.anchorDate}T00:00:00.000Z`),
      teacherId: teacher.id,
      roomId: room.id,
      // overtime is paid as honorarium, so only an admin can change it
      isOvertime: actor.role === 'ADMIN' ? (input.isOvertime ?? false) : current.isOvertime,
    },
    include: scheduleInclude,
  })

  return toScheduleEntry(row)
}

export async function createCancellationAnnouncement(
  entry: ScheduleEntry,
  dateLabel: string,
  authorId?: number,
  actorRole?: string,
) {
  const teacher = await findTeacherByFullName(entry.teacher)

  if (actorRole === 'ADMIN') {
    // notify the teacher
    await prisma.announcement.create({
      data: {
        title: `Class cancelled: ${entry.subject}`,
        body: `${entry.teacher}'s ${entry.subject} class on ${dateLabel} at ${entry.start} (${entry.room}) has been cancelled.`,
        targetTeacherId: teacher?.id ?? null,
        authorId: authorId ?? null,
      },
    })
  } else {
    // notify all admins only
    const admins = await prisma.user.findMany({ where: { role: 'ADMIN' } })
    await Promise.all(admins.map(admin =>
      prisma.announcement.create({
        data: {
          title: `Class cancelled: ${entry.subject}`,
          body: `${entry.teacher} has cancelled their ${entry.subject} class on ${dateLabel} at ${entry.start} (${entry.room}).`,
          targetTeacherId: admin.id,
          authorId: authorId ?? null,
        },
      })
    ))
  }
}

export async function createScheduleUpdateAnnouncement(
  prev: ScheduleEntry,
  updated: ScheduleCreateInput,
  authorId?: number,
  actorRole?: string,
) {
  const changes: string[] = []
  if (prev.day !== updated.day) {
    changes.push(`day changed from ${prev.day} to ${updated.day}`)
  }
  if (prev.start !== updated.start) {
    changes.push(`start time changed from ${prev.start} to ${updated.start}`)
  }
  if (prev.end !== updated.end) {
    changes.push(`end time changed from ${prev.end} to ${updated.end}`)
  }
  if (prev.room !== updated.room) {
    changes.push(`room changed from ${prev.room} to ${updated.room}`)
  }
  if (changes.length === 0) return

  const teacher = await findTeacherByFullName(updated.teacher)
  const body = actorRole === 'ADMIN'
    ? `${updated.teacher}'s ${updated.subject} class has been updated — ${changes.join(', ')}.`
    : `Your ${updated.subject} class has been updated — ${changes.join(', ')}.`

  await prisma.announcement.create({
    data: {
      title: `Schedule update: ${updated.subject}`,
      body,
      targetTeacherId: teacher?.id,
      authorId: authorId ?? null,
    },
  })
}
