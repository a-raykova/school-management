import { prisma } from '@/lib/prisma'
import { jsonError, jsonOk, parseJsonBody, serverError } from '@/lib/api-response'
import { requireAdmin } from '@/lib/require-admin'
import { groupInclude } from '@/lib/db-helpers'
import { toGroup } from '@/lib/mappers'
import { archiveOrDeleteIfUsed } from '@/lib/archive-or-delete'
import { findTeacherClashForHandover } from '@/lib/schedule-service'
import {
  type GroupBody,
  type GroupChanges,
  findActiveTeacher,
  formatDateRange,
  isISODate,
  isUniqueViolation,
  moveGroupClasses,
  teacherLabel,
  validateGroupBody,
} from '@/lib/group-service'

type RouteContext = { params: Promise<{ id: string }> }

function parseId(id: string) {
  const n = Number(id)
  return Number.isInteger(n) && n > 0 ? n : null
}

// admin-only: edit name / teacher / number of children, or restore an archived group.
// Every real change is written to GroupChange (who, when, from → to).
export async function PATCH(request: Request, context: RouteContext) {
  const params = await context.params
  const { dbUser, error } = await requireAdmin()
  if (error) return error

  const groupId = parseId(params.id)
  if (!groupId) return jsonError('Invalid group id')

  const body = await parseJsonBody<GroupBody & { moveClassesFrom?: string }>(request)
  if (!body) return jsonError('Invalid group payload')
  if (body.moveClassesFrom !== undefined && !isISODate(body.moveClassesFrom)) {
    return jsonError('Invalid date for moving the classes')
  }

  const validationError = validateGroupBody(body, { requireAll: false })
  if (validationError) return jsonError(validationError)

  const existing = await prisma.group.findUnique({ where: { id: groupId }, include: groupInclude() })
  if (!existing) return jsonError('Group not found', 404)

  // build the diff — only fields that actually change end up in history
  const changes: GroupChanges = {}
  const data: { name?: string; teacherId?: number; studentCount?: number; isActive?: boolean } = {}

  if (body.name !== undefined && body.name.trim() !== existing.name) {
    data.name = body.name.trim()
    changes.name = { from: existing.name, to: data.name }
  }

  if (body.teacherId !== undefined && body.teacherId !== existing.teacherId) {
    const { teacher, error: teacherError } = await findActiveTeacher(body.teacherId)
    if (!teacher) return jsonError(teacherError!, 404)
    data.teacherId = teacher.id
    changes.teacher = { from: teacherLabel(existing.teacher), to: teacherLabel(teacher) }
  }

  // permanent teacher change: also hand over the group's existing classes from this date on
  const moveFrom = data.teacherId !== undefined ? body.moveClassesFrom : undefined

  if (body.studentCount !== undefined && body.studentCount !== existing.studentCount) {
    data.studentCount = body.studentCount
    changes.studentCount = { from: existing.studentCount, to: body.studentCount }
  }

  // the new teacher must be free at the times of the classes they take over
  if (moveFrom && changes.teacher) {
    const clash = await findTeacherClashForHandover(groupId, String(changes.teacher.to), moveFrom)
    if (clash) return jsonError(clash, 409)
  }

  const statusChanged = body.isActive !== undefined && body.isActive !== existing.isActive
  if (statusChanged) data.isActive = body.isActive

  // nothing changed → don't touch the row and don't write an empty history entry
  if (Object.keys(changes).length === 0 && !statusChanged) {
    return jsonOk(toGroup(existing))
  }

  try {
    const updated = await prisma.$transaction(async (tx) => {
      if (moveFrom && data.teacherId !== undefined) {
        const moved = await moveGroupClasses(tx, groupId, data.teacherId, moveFrom)
        changes.classesMoved = {
          from: null,
          to: `${moved} class${moved === 1 ? '' : 'es'} from ${formatDateRange(moveFrom, moveFrom)}`,
        }
      }

      const row = await tx.group.update({ where: { id: groupId }, data, include: groupInclude() })

      if (Object.keys(changes).length > 0) {
        await tx.groupChange.create({
          data: { groupId, action: 'UPDATED', changes, changedById: dbUser.id },
        })
      }
      if (statusChanged) {
        await tx.groupChange.create({
          data: {
            groupId,
            action: body.isActive ? 'RESTORED' : 'ARCHIVED',
            changes: {},
            changedById: dbUser.id,
          },
        })
      }
      return row
    })
    return jsonOk(toGroup(updated))
  } catch (e) {
    if (isUniqueViolation(e)) return jsonError('A group with that name already exists', 409)
    return serverError(e, 'Failed to update group')
  }
}

// admin-only: delete the group outright if no class uses it,
// otherwise archive it so existing classes keep working
export async function DELETE(_request: Request, context: RouteContext) {
  const params = await context.params
  const { dbUser, error } = await requireAdmin()
  if (error) return error

  const groupId = parseId(params.id)
  if (!groupId) return jsonError('Invalid group id')

  const existing = await prisma.group.findUnique({ where: { id: groupId } })
  if (!existing) return jsonError('Group not found', 404)

  const result = await archiveOrDeleteIfUsed({
    countWhere: { groupId },
    // history rows are removed with the group (onDelete: Cascade)
    deleteFn: () => prisma.group.delete({ where: { id: groupId } }),
    archiveFn: () =>
      prisma.$transaction(async (tx) => {
        const row = await tx.group.update({
          where: { id: groupId },
          data: { isActive: false },
          include: groupInclude(),
        })
        await tx.groupChange.create({
          data: { groupId, action: 'ARCHIVED', changes: {}, changedById: dbUser.id },
        })
        return row
      }),
  })

  if (result.deleted) return jsonOk({ deleted: true })
  return jsonOk({ deleted: false, archived: true, group: toGroup(result.row), classCount: result.classCount })
}
