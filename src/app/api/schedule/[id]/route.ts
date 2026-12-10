import { prisma } from '@/lib/prisma'
import { jsonError, jsonOk, parseJsonBody, serverError } from '@/lib/api-response'
import { scheduleInclude } from '@/lib/db-helpers'
import { toScheduleEntry } from '@/lib/mappers'
import type { ScheduleCreateInput } from '@/lib/mappers'
import {
  ScheduleError,
  classHasStarted,
  createCancellationAnnouncement,
  deleteOrEndScheduleEntry,
  createScheduleUpdateAnnouncement,
  editScheduleEntry,
  type EditScope,
} from '@/lib/schedule-service'
import { requireAuth } from '@/lib/require-auth'

type RouteContext = { params: Promise<{ id: string }> }

function parseId(id: string) {
  const n = Number(id)
  return Number.isInteger(n) && n > 0 ? n : null
}

export async function PATCH(request: Request, context: RouteContext) {
  const params = await context.params
  //admin only
  const { dbUser, error } = await requireAuth()
  if (error) return error

  const entryId = parseId(params.id)
  if (!entryId) return jsonError('Invalid schedule entry id')

  // scope/date: which dates of a recurring class change (see editScheduleEntry)
  const body = await parseJsonBody<ScheduleCreateInput & { scope?: EditScope; date?: string }>(request)
  if (!body?.day || !body.room) {
    return jsonError('Invalid schedule entry payload')
  }
  const scope: EditScope = body.scope ?? 'all'
  if (!['all', 'following', 'this'].includes(scope)) return jsonError('Invalid scope')

  const existing = await prisma.scheduleEntry.findUnique({
    where: { id: entryId },
    include: scheduleInclude,
  })
  if (!existing) return jsonError('Schedule entry not found', 404)

  // teachers can only edit their own entries
  if (dbUser.role !== 'ADMIN' && existing.teacherId !== dbUser.id) {
    return jsonError('Forbidden', 403)
  }

  // teachers cannot reassign entries to other teachers
  if (dbUser.role !== 'ADMIN') {
    body.teacher = `${dbUser.firstName} ${dbUser.lastName}`
  }

  const prev = toScheduleEntry(existing)

  try {
    const updated = await editScheduleEntry(
      entryId,
      body,
      { id: dbUser.id, role: dbUser.role },
      existing.groupId,
      scope,
      body.date,
    )
    // use the saved entry: teacher and subject come from the group, not from the request
    await createScheduleUpdateAnnouncement(prev, updated, dbUser.id, dbUser.role)
    return jsonOk(updated)
  } catch (e) {
    if (e instanceof ScheduleError) return jsonError(e.message, e.status)
    return serverError(e, 'Failed to save schedule entry')
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  const params = await context.params
  const { dbUser, error } = await requireAuth()
  if (error) return error

  const entryId = parseId(params.id)
  if (!entryId) return jsonError('Invalid schedule entry id')

  const existing = await prisma.scheduleEntry.findUnique({
    where: { id: entryId },
    include: scheduleInclude,
  })
  if (!existing) return jsonError('Schedule entry not found', 404)

  // teachers can only delete their own entries
  if (dbUser.role !== 'ADMIN' && existing.teacherId !== dbUser.id) {
    return jsonError('Forbidden', 403)
  }

  const entry = toScheduleEntry(existing)
  // a teacher can only delete a class that hasn't taken place yet;
  // after that only an admin can stop it (its past hours are kept)
  if (dbUser.role !== 'ADMIN' && classHasStarted(entry)) {
    return jsonError('This class has already taken place. Ask an admin to remove it.', 403)
  }

  const result = await deleteOrEndScheduleEntry(entry)
  await createCancellationAnnouncement(
    entry,
    result === 'ended' ? `${entry.day} (all future occurrences)` : `${entry.day} (all occurrences)`,
    dbUser.id,
    dbUser.role
  )

  // `ended`: the class stays for the past (worked hours) but has no future dates
  return jsonOk({ ok: true, result })
}