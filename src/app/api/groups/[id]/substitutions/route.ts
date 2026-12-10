import { prisma } from '@/lib/prisma'
import { jsonError, jsonOk, parseJsonBody } from '@/lib/api-response'
import { requireAdmin } from '@/lib/require-admin'
import { groupInclude } from '@/lib/db-helpers'
import { fullName, toGroup } from '@/lib/mappers'
import {
  dateOnly,
  findActiveTeacher,
  formatDateRange,
  isISODate,
  teacherLabel,
} from '@/lib/group-service'
import { findSubstituteClash } from '@/lib/schedule-service'

type RouteContext = { params: Promise<{ id: string }> }

type SubstitutionBody = {
  substituteId?: number
  startDate?: string
  endDate?: string
  note?: string | null
}

// admin-only: add a temporary substitute teacher to a group, e.g. while
// the regular teacher is sick. Every class of the group in that date range
// shows up in the substitute's schedule and counts in their worked hours.
export async function POST(request: Request, context: RouteContext) {
  const params = await context.params
  const { dbUser, error } = await requireAdmin()
  if (error) return error

  const groupId = Number(params.id)
  if (!Number.isInteger(groupId) || groupId <= 0) return jsonError('Invalid group id')

  const body = await parseJsonBody<SubstitutionBody>(request)
  if (!body) return jsonError('Invalid substitution payload')

  if (!Number.isInteger(body.substituteId) || (body.substituteId as number) <= 0) {
    return jsonError('Please choose a substitute teacher')
  }
  if (!isISODate(body.startDate) || !isISODate(body.endDate)) {
    return jsonError('Please choose valid start and end dates')
  }
  if (body.endDate < body.startDate) {
    return jsonError('The end date cannot be before the start date')
  }
  const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim() : null

  const group = await prisma.group.findUnique({ where: { id: groupId }, include: groupInclude() })
  if (!group) return jsonError('Group not found', 404)
  if (!group.isActive) return jsonError('This group is archived')

  const { teacher: substitute, error: teacherError } = await findActiveTeacher(body.substituteId!)
  if (!substitute) return jsonError(teacherError!, 404)
  if (substitute.id === group.teacherId) {
    return jsonError(`${teacherLabel(substitute)} already teaches this group`)
  }

  // one substitute per day: reject ranges that overlap an existing substitution
  const overlap = await prisma.groupSubstitution.findFirst({
    where: {
      groupId,
      startDate: { lte: dateOnly(body.endDate) },
      endDate: { gte: dateOnly(body.startDate) },
    },
    include: { substitute: { select: { firstName: true, lastName: true } } },
  })
  if (overlap) {
    const range = formatDateRange(
      overlap.startDate.toISOString().slice(0, 10),
      overlap.endDate.toISOString().slice(0, 10),
    )
    return jsonError(
      `${teacherLabel(overlap.substitute)} is already substituting for this group on ${range}. Remove that substitution first.`,
      409,
    )
  }

  // the substitute can't be in two classes at once
  const clash = await findSubstituteClash(groupId, fullName(substitute.firstName, substitute.lastName), body.startDate, body.endDate)
  if (clash) return jsonError(clash, 409)

  const range = formatDateRange(body.startDate, body.endDate)
  const substituteName = teacherLabel(substitute)
  const regularName = teacherLabel(group.teacher)

  const updated = await prisma.$transaction(async (tx) => {
    await tx.groupSubstitution.create({
      data: {
        groupId,
        substituteId: substitute.id,
        startDate: dateOnly(body.startDate!),
        endDate: dateOnly(body.endDate!),
        note,
        createdById: dbUser.id,
      },
    })
    await tx.groupChange.create({
      data: {
        groupId,
        action: 'UPDATED',
        changedById: dbUser.id,
        changes: { substitute: { from: null, to: `${substituteName} · ${range}${note ? ` (${note})` : ''}` } },
      },
    })
    // let both teachers know
    await tx.announcement.create({
      data: {
        title: `Substitution: ${group.name}`,
        body: `You will teach ${group.name} instead of ${regularName} on ${range}.${note ? ` Note: ${note}` : ''}`,
        targetTeacherId: substitute.id,
        authorId: dbUser.id,
      },
    })
    await tx.announcement.create({
      data: {
        title: `Substitution: ${group.name}`,
        body: `${substituteName} will teach ${group.name} instead of you on ${range}.`,
        targetTeacherId: group.teacherId,
        authorId: dbUser.id,
      },
    })
    return tx.group.findUniqueOrThrow({ where: { id: groupId }, include: groupInclude() })
  })

  return jsonOk(toGroup(updated), 201)
}
