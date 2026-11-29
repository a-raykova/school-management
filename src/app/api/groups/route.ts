import { prisma } from '@/lib/prisma'
import { jsonError, jsonOk, parseJsonBody, serverError } from '@/lib/api-response'
import { requireAdmin } from '@/lib/require-admin'
import { requireAuth } from '@/lib/require-auth'
import { groupInclude } from '@/lib/db-helpers'
import { toGroup } from '@/lib/mappers'
import {
  type GroupBody,
  findActiveTeacher,
  isUniqueViolation,
  teacherLabel,
  validateGroupBody,
} from '@/lib/group-service'

// admins get every group; teachers only get their own
// (the "Add class" dropdown needs them, the Groups page itself is admin-only)
export async function GET() {
  const { dbUser, error } = await requireAuth()
  if (error) return error

  const groups = await prisma.group.findMany({
    where: dbUser.role === 'ADMIN' ? undefined : { teacherId: dbUser.id },
    include: groupInclude(),
    orderBy: { name: 'asc' },
  })
  return jsonOk(groups.map(toGroup))
}

// admin-only: create a group and write its first history entry
export async function POST(request: Request) {
  const { dbUser, error } = await requireAdmin()
  if (error) return error

  const body = await parseJsonBody<GroupBody>(request)
  if (!body) return jsonError('Invalid group payload')

  const validationError = validateGroupBody(body, { requireAll: true })
  if (validationError) return jsonError(validationError)

  const { teacher, error: teacherError } = await findActiveTeacher(body.teacherId!)
  if (!teacher) return jsonError(teacherError!, 404)

  const name = body.name!.trim()
  const studentCount = body.studentCount!

  try {
    const group = await prisma.$transaction(async (tx) => {
      const created = await tx.group.create({
        data: { name, studentCount, teacherId: teacher.id },
        include: groupInclude(),
      })
      await tx.groupChange.create({
        data: {
          groupId: created.id,
          action: 'CREATED',
          changedById: dbUser.id,
          changes: {
            name: { from: null, to: name },
            teacher: { from: null, to: teacherLabel(teacher) },
            studentCount: { from: null, to: studentCount },
          },
        },
      })
      return created
    })
    return jsonOk(toGroup(group), 201)
  } catch (e) {
    if (isUniqueViolation(e)) return jsonError('A group with that name already exists', 409)
    return serverError(e, 'Failed to create group')
  }
}
