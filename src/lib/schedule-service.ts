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
import type { ClassSubstitution, ScheduleEntry } from '@/types'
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
  substitutionOn,
  teacherOn,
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
  // a one-off class happens exactly on its date, so the day of the week must match it
  // (otherwise it would never show up in the schedule)
  if (input.recurrence === 'once' && dayNameOf(input.anchorDate) !== input.day) {
    throw new ScheduleError(`The date ${input.anchorDate} is not a ${input.day}`, 400)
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

/** substitutions of a group, in the shape the schedule helpers understand */
async function groupSubstitutions(groupId: number | null | undefined): Promise<ClassSubstitution[]> {
  if (!groupId) return []
  const rows = await prisma.groupSubstitution.findMany({
    where: { groupId },
    include: { substitute: { select: { firstName: true, lastName: true } } },
  })
  return rows.map((s) => ({
    from: s.startDate.toISOString().slice(0, 10),
    to: s.endDate.toISOString().slice(0, 10),
    teacher: fullName(s.substitute.firstName, s.substitute.lastName),
  }))
}

/**
 * A teacher can't be in two classes at the same time. Throws a 409 if the
 * teacher of the new/edited class already teaches another class that overlaps
 * it on any date. "Who teaches" is checked per date, so substitutions count:
 * a substitute is busy on the days they cover, the regular teacher isn't.
 */
async function assertNoTeacherConflict(
  teacherName: string,
  weekday: Weekday,
  input: ScheduleCreateInput,
  groupId: number | null,
  excludeEntryId?: number,
) {
  // Step 1: same weekday, overlapping times (any room, any teacher — substitutes
  // can make a class someone else's on a given day)
  const rows = await prisma.scheduleEntry.findMany({
    where: {
      weekday,
      id: excludeEntryId ? { not: excludeEntryId } : undefined,
      startTime: { lt: input.end },
      endTime: { gt: input.start },
    },
    include: scheduleInclude,
  })
  if (rows.length === 0) return

  // Step 2: find the first date on which both classes happen with the same teacher
  const candidate: ScheduleEntry = {
    id: -1,
    ...input,
    teacher: teacherName,
    exceptions: [],
    substitutions: await groupSubstitutions(groupId),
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
      const date = dateForDayInWeek(week, existing.day)
      const who = teacherOn(candidate, date)
      if (teacherOn(existing, date) === who) {
        earliest = { date, existing, who }
        break
      }
    }
  }

  if (earliest) {
    throw new ScheduleError(
      `${earliest.who} already has a class ("${earliest.existing.subject}") from ${earliest.existing.start} to ${earliest.existing.end} on ${formatClashDate(earliest.date)}`,
      409,
    )
  }
}

/**
 * Before adding a substitution: would the substitute end up in two classes at once?
 * Checks every day of the range. Returns an error message, or null if they're free.
 */
export async function findSubstituteClash(
  groupId: number,
  substituteName: string,
  startISO: string,
  endISO: string,
): Promise<string | null> {
  const all = (await prisma.scheduleEntry.findMany({ include: scheduleInclude })).map(toScheduleEntry)
  const groupEntries = all.filter((e) => e.groupId === groupId)
  const others = all.filter((e) => e.groupId !== groupId)

  for (let d = parseISODate(startISO); toISO(d) <= endISO; d = addDays(d, 1)) {
    const week = getWeekStart(d)
    const dayName = ALL_DAYS[(d.getDay() + 6) % 7] // Monday-first
    for (const g of groupEntries) {
      if (g.day !== dayName || !entryOccursInWeek(g, week)) continue
      const clash = others.find((o) =>
        o.day === dayName &&
        o.start < g.end && o.end > g.start &&
        entryOccursInWeek(o, week) &&
        teacherOn(o, d) === substituteName,
      )
      if (clash) {
        return `${substituteName} already has a class ("${clash.subject}") from ${clash.start} to ${clash.end} on ${formatClashDate(d)}, at the same time as this group (${g.start}–${g.end})`
      }
    }
  }
  return null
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
    fullName(teacher.firstName, teacher.lastName),
    weekday,
    { ...input, subject, endDate: null },
    group?.id ?? null,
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
    // a moved class can't get a first date in the past (it would count as worked hours)
    if (input.anchorDate !== existing.anchorDate && input.anchorDate < schoolNow().date) {
      throw new ScheduleError('The class can\'t be moved to a date in the past', 403)
    }
    if (timingChanged && classHasStarted(existing)) {
      throw new ScheduleError(
        'This class has already taken place, so its day, time or group can\'t be changed for all dates. Choose "This and following" or "Only this date".',
        403,
      )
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
    fullName(teacher.firstName, teacher.lastName),
    weekday,
    { ...input, subject, endDate: current.endDate ? current.endDate.toISOString().slice(0, 10) : null },
    group?.id ?? null,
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

/* ───────────── editing a recurring class: only this date / this and following ───────────── */

/** which dates an edit of a recurring class applies to */
export type EditScope = 'all' | 'following' | 'this'

const DAY_MS = 24 * 60 * 60 * 1000

function isISODateString(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = new Date(`${v}T00:00:00.000Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

/** 'Monday' … 'Sunday' for an ISO date */
function dayNameOf(iso: string): string {
  return ALL_DAYS[(parseISODate(iso).getDay() + 6) % 7]
}

function sameWeek(a: string, b: string): boolean {
  return getWeekStart(parseISODate(a)).getTime() === getWeekStart(parseISODate(b)).getTime()
}

/** true if the class really takes place on this date (not cancelled, not ended) */
function occursOn(entry: ScheduleEntry, iso: string): boolean {
  if (dayNameOf(iso) !== entry.day) return false
  return entryOccursInWeek(entry, getWeekStart(parseISODate(iso)))
}

/** a date (with a start time) that is in the past or starts in less than 5 minutes */
function isLockedForTeacher(iso: string, start: string, now = schoolNow()): boolean {
  if (iso < now.date) return true
  return iso === now.date && now.minutes >= timeToMinutes(start) - EDIT_LOCK_MINUTES
}

/**
 * Edit a class. For a recurring class `scope` says which dates change:
 * - 'all':       the whole class, past dates included (rewrites worked hours)
 * - 'following': from `dateISO` on — the old class ends the day before and a new
 *                one continues with the changes; earlier dates stay as they were
 * - 'this':      only `dateISO` — that date is cancelled and a one-off class is
 *                created instead, on a date in the same week (body.anchorDate)
 * Returns the saved class (the new one for 'following' / 'this').
 */
export async function editScheduleEntry(
  id: number,
  rawInput: ScheduleCreateInput,
  actor: ScheduleActor,
  previousGroupId: number | null,
  scope: EditScope = 'all',
  dateISO?: string,
): Promise<ScheduleEntry> {
  const currentRow = await prisma.scheduleEntry.findUnique({ where: { id }, include: scheduleInclude })
  if (!currentRow) throw new ScheduleError('Schedule entry not found', 404)
  const existing = toScheduleEntry(currentRow)

  // a one-off class has only one date — the scope doesn't matter
  if (scope === 'all' || existing.recurrence === 'once') {
    return updateScheduleEntry(id, rawInput, actor, previousGroupId)
  }

  if (!isISODateString(dateISO)) throw new ScheduleError('Please choose the date to change', 400)
  if (!occursOn(existing, dateISO)) {
    throw new ScheduleError('This class doesn\'t take place on that date', 400)
  }
  const isAdmin = actor.role === 'ADMIN'
  if (!isAdmin && isLockedForTeacher(dateISO, existing.start)) {
    throw new ScheduleError('This date has already passed or starts in less than 5 minutes — it can no longer be changed', 403)
  }

  if (scope === 'this') return editSingleDate(currentRow, existing, rawInput, actor, previousGroupId, dateISO)

  // 'following' from the very first date = the whole class
  if (dateISO <= existing.anchorDate) {
    return updateScheduleEntry(id, rawInput, actor, previousGroupId)
  }
  return splitFromDate(currentRow, existing, rawInput, actor, previousGroupId, dateISO)
}

type ScheduleRow = NonNullable<Awaited<ReturnType<typeof prisma.scheduleEntry.findUnique<{
  where: { id: number }
  include: typeof scheduleInclude
}>>>>

/** "Only this date": cancel `dateISO` and add a one-off class in the same week */
async function editSingleDate(
  currentRow: ScheduleRow,
  existing: ScheduleEntry,
  rawInput: ScheduleCreateInput,
  actor: ScheduleActor,
  previousGroupId: number | null,
  dateISO: string,
): Promise<ScheduleEntry> {
  const newDate = rawInput.anchorDate
  if (!isISODateString(newDate)) throw new ScheduleError('Please choose a valid date', 400)
  if (!sameWeek(newDate, dateISO)) {
    throw new ScheduleError('"Only this date" can only move the class within the same week', 400)
  }
  const input = sanitizeScheduleInput({ ...rawInput, day: dayNameOf(newDate), recurrence: 'once', anchorDate: newDate })

  if (actor.role !== 'ADMIN' && isLockedForTeacher(input.anchorDate, input.start)) {
    throw new ScheduleError('The new date and time are in the past or start in less than 5 minutes', 400)
  }

  const { teacher, room, weekday, group, subject } = await resolveScheduleRelations(input, {
    actor,
    previousGroupId,
    previousTeacherId: currentRow.teacherId,
  })
  // the original class doesn't take place on `dateISO` any more, so it's left out of the checks
  await assertNoRoomConflict(room.id, weekday, { ...input, subject, endDate: null }, existing.id)
  await assertNoTeacherConflict(
    fullName(teacher.firstName, teacher.lastName),
    weekday,
    { ...input, subject, endDate: null },
    group?.id ?? null,
    existing.id,
  )

  const created = await prisma.$transaction(async (tx) => {
    await tx.scheduleException.upsert({
      where: { scheduleEntryId_cancelledDate: { scheduleEntryId: existing.id, cancelledDate: dateOnlyUTC(dateISO) } },
      create: { scheduleEntryId: existing.id, cancelledDate: dateOnlyUTC(dateISO) },
      update: {},
    })
    return tx.scheduleEntry.create({
      data: {
        subject,
        groupId: group?.id ?? null,
        weekday,
        startTime: input.start,
        endTime: input.end,
        duration: input.duration,
        color: input.color ?? null,
        recurrence: 'ONCE',
        anchorDate: dateOnlyUTC(input.anchorDate),
        teacherId: teacher.id,
        roomId: room.id,
        // overtime is paid as honorarium, so only an admin can change it
        isOvertime: actor.role === 'ADMIN' ? (input.isOvertime ?? false) : currentRow.isOvertime,
      },
      include: scheduleInclude,
    })
  })
  return toScheduleEntry(created)
}

/** "This and following": end the old class the day before `dateISO`, continue with a new one */
async function splitFromDate(
  currentRow: ScheduleRow,
  existing: ScheduleEntry,
  rawInput: ScheduleCreateInput,
  actor: ScheduleActor,
  previousGroupId: number | null,
  dateISO: string,
): Promise<ScheduleEntry> {
  // first date of the new class: the (new) day in the week of `dateISO`, or a week
  // later if that day comes before `dateISO` (moving Wednesday → Monday)
  const weekStart = getWeekStart(parseISODate(dateISO))
  let firstDate = dateForDayInWeek(weekStart, rawInput.day)
  if (toISO(firstDate) < dateISO) firstDate = new Date(firstDate.getTime() + 7 * DAY_MS)
  const newAnchor = toISO(firstDate)

  if (existing.endDate && newAnchor > existing.endDate) {
    throw new ScheduleError('The class ends before that date', 400)
  }

  const input = sanitizeScheduleInput({ ...rawInput, anchorDate: newAnchor })
  if (actor.role !== 'ADMIN' && isLockedForTeacher(input.anchorDate, input.start)) {
    throw new ScheduleError('The new first date is in the past or starts in less than 5 minutes', 400)
  }

  const { teacher, room, weekday, group, subject } = await resolveScheduleRelations(input, {
    actor,
    previousGroupId,
    previousTeacherId: currentRow.teacherId,
  })
  // the new class keeps the old one's end date (if any); the old class itself is
  // left out of the checks, its dates from `dateISO` on are being replaced
  const candidate = { ...input, subject, endDate: existing.endDate ?? null }
  await assertNoRoomConflict(room.id, weekday, candidate, existing.id)
  await assertNoTeacherConflict(
    fullName(teacher.firstName, teacher.lastName),
    weekday,
    candidate,
    group?.id ?? null,
    existing.id,
  )

  const created = await prisma.$transaction(async (tx) => {
    await tx.scheduleEntry.update({
      where: { id: existing.id },
      data: { endDate: dateOnlyUTC(dayBefore(dateISO)) },
    })
    const row = await tx.scheduleEntry.create({
      data: {
        subject,
        groupId: group?.id ?? null,
        weekday,
        startTime: input.start,
        endTime: input.end,
        duration: input.duration,
        color: input.color ?? null,
        recurrence: UI_RECURRENCE_TO_PRISMA[input.recurrence],
        anchorDate: dateOnlyUTC(input.anchorDate),
        endDate: currentRow.endDate,
        teacherId: teacher.id,
        roomId: room.id,
        isOvertime: actor.role === 'ADMIN' ? (input.isOvertime ?? false) : currentRow.isOvertime,
      },
    })
    // cancelled dates from the new first date on stay cancelled
    const keep = (existing.exceptions ?? []).filter((d) => d >= newAnchor)
    if (keep.length > 0) {
      await tx.scheduleException.createMany({
        data: keep.map((d) => ({ scheduleEntryId: row.id, cancelledDate: dateOnlyUTC(d) })),
      })
    }
    return tx.scheduleEntry.findUniqueOrThrow({ where: { id: row.id }, include: scheduleInclude })
  })
  return toScheduleEntry(created)
}

function dateOnlyUTC(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`)
}

/**
 * Before handing a group's classes to a new teacher from `fromISO`: is that teacher
 * free at those times? Days covered by a substitute are skipped (the substitute
 * teaches them). Returns a message for the first clash, or null.
 */
export async function findTeacherClashForHandover(
  groupId: number,
  newTeacherName: string,
  fromISO: string,
): Promise<string | null> {
  const all = (await prisma.scheduleEntry.findMany({ include: scheduleInclude })).map(toScheduleEntry)
  const groupEntries = all.filter((e) => e.groupId === groupId && !(e.endDate && e.endDate < fromISO))
  const others = all.filter((e) => e.groupId !== groupId)
  const firstWeek = getWeekStart(parseISODate(fromISO))

  for (let i = 0; i < CONFLICT_HORIZON_WEEKS; i++) {
    const week = addWeeks(firstWeek, i)
    for (const g of groupEntries) {
      if (!entryOccursInWeek(g, week)) continue
      const d = dateForDayInWeek(week, g.day)
      if (toISO(d) < fromISO || substitutionOn(g, d)) continue
      const clash = others.find((o) =>
        o.day === g.day &&
        o.start < g.end && o.end > g.start &&
        entryOccursInWeek(o, week) &&
        teacherOn(o, d) === newTeacherName,
      )
      if (clash) {
        return `${newTeacherName} already has a class ("${clash.subject}") from ${clash.start} to ${clash.end} on ${formatClashDate(d)}, at the same time as this group (${g.start}–${g.end})`
      }
    }
  }
  return null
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
