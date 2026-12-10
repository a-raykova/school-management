import { prisma } from '@/lib/prisma'
import { jsonError, jsonOk, parseJsonBody } from '@/lib/api-response'
import { scheduleInclude } from '@/lib/db-helpers'
import { toScheduleEntry } from '@/lib/mappers'
import { createCancellationAnnouncement } from '@/lib/schedule-service'
import { entryOccursInWeek, getWeekStart, parseISODate, teacherOn } from '@/utils/schedule'
import { ALL_DAYS } from '@/constants'
import { schoolNow, timeToMinutes } from '@/lib/school-time'
import { requireAuth } from '@/lib/require-auth'

type RouteContext = { params: Promise<{ id: string }> }

export async function POST(request: Request, context: RouteContext) {
  const params = await context.params
  const { dbUser, error } = await requireAuth()
  if (error) return error

  const entryId = Number(params.id)
  if (!Number.isInteger(entryId) || entryId <= 0) {
    return jsonError('Invalid schedule entry id')
  }

  const body = await parseJsonBody<{ date: string }>(request)
  if (!body?.date || !/^\d{4}-\d{2}-\d{2}$/.test(body.date) || Number.isNaN(Date.parse(body.date))) {
    return jsonError('A valid date (YYYY-MM-DD) is required')
  }

  const existing = await prisma.scheduleEntry.findUnique({
    where: { id: entryId },
    include: scheduleInclude,
  })
  if (!existing) return jsonError('Schedule entry not found', 404)

  // teachers can only add exceptions to their own entries
  if (dbUser.role !== 'ADMIN' && existing.teacherId !== dbUser.id) {
    return jsonError('Forbidden', 403)
  }

  const entry = toScheduleEntry(existing)
  if (entry.exceptions?.includes(body.date)) {
    return jsonOk(entry)
  }

  // the date has to be a real date of this class
  const day = parseISODate(body.date)
  if (entry.day !== ALL_DAYS[(day.getDay() + 6) % 7] || !entryOccursInWeek(entry, getWeekStart(day))) {
    return jsonError('This class does not take place on that date')
  }

  // teachers can only cancel upcoming dates (a past date would change worked hours),
  // and not from 5 minutes before the start
  if (dbUser.role !== 'ADMIN') {
    const now = schoolNow()
    const tooLate =
      body.date < now.date ||
      (body.date === now.date && timeToMinutes(entry.start) - 5 <= now.minutes)
    if (tooLate) return jsonError('This date has already passed or the class is about to start. Ask an admin.', 403)
  }

  await prisma.scheduleException.create({
    data: {
      scheduleEntryId: entryId,
      cancelledDate: new Date(`${body.date}T00:00:00.000Z`),
    },
  })

  // if a substitute teaches that day, they're the one to notify
  await createCancellationAnnouncement(
    { ...entry, teacher: teacherOn(entry, parseISODate(body.date)) },
    body.date,
    dbUser.id,
    dbUser.role,
  )

  const updated = await prisma.scheduleEntry.findUnique({
    where: { id: entryId },
    include: scheduleInclude,
  })

  return jsonOk(toScheduleEntry(updated!))
}