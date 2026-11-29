import { prisma } from '@/lib/prisma'
import { fullName } from '@/lib/mappers'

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
