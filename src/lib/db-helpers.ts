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
  // group classes show the group's current name
  group: { select: { name: true } },
} as const

// what every group query loads: the teacher's name for the table and the history
// (a function, so more can be added later without touching the callers)
export function groupInclude() {
  return {
    teacher: { select: { firstName: true, lastName: true } },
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

