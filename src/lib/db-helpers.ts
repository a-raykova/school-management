import { schoolNow } from '@/lib/school-time'
import { prisma } from '@/lib/prisma'

export async function findTeacherByFullName(fullName: string) {
  const parts = fullName.trim().split(/\s+/)
  const firstName = parts[0]
  const lastName = parts.slice(1).join(' ') || firstName
  return prisma.user.findFirst({
    where: { firstName, lastName, role: 'TEACHER' },
  })
}

export async function findRoomByName(name: string) {
  return prisma.room.findUnique({ where: { name } })
}

export const scheduleInclude = {
  teacher: true,
  room: true,
  exceptions: true,
  // substitutions travel with every class, so the UI can show who teaches it
  // on a given day and count worked hours for the right teacher
  group: {
    include: {
      substitutions: {
        include: { substitute: { select: { firstName: true, lastName: true } } },
        orderBy: { startDate: 'asc' },
      },
    },
  },
} as const

/** today (on the school's clock) as a UTC-midnight Date, for comparing with @db.Date columns */
export function todayDateOnly(): Date {
  return new Date(`${schoolNow().date}T00:00:00.000Z`)
}

// a function, so "today" is evaluated on every request, not once at server start
export function groupInclude() {
  return {
    teacher: { select: { firstName: true, lastName: true } },
    substitutions: {
      // current and upcoming only; past substitutions are in the group's history
      where: { endDate: { gte: todayDateOnly() } },
      include: { substitute: { select: { firstName: true, lastName: true } } },
      orderBy: { startDate: 'asc' as const },
    },
  } as const
}

export async function findGroupById(groupId: number) {
  if (!Number.isInteger(groupId) || groupId <= 0) return null
  return prisma.group.findUnique({ where: { id: groupId }, include: groupInclude() })
}

//връща null ако няма преподавател с роля TEACHER - не използван в момента
export async function findTeacherById(teacherId: number) {
  if (!Number.isInteger(teacherId) || teacherId <= 0) return null;
 
  return prisma.user.findFirst({
    where: { id: teacherId, role: "TEACHER" },
  });
}

