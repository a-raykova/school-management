import { prisma } from '@/lib/prisma'
import { jsonError, jsonOk, parseJsonBody, serverError } from '@/lib/api-response'
import { scheduleInclude } from '@/lib/db-helpers'
import { toScheduleEntry } from '@/lib/mappers'
import { ScheduleError, createScheduleEntries, createScheduleEntry } from '@/lib/schedule-service'
import { ALL_DAYS } from '@/constants'
import type { ScheduleCreateInput } from '@/lib/mappers'
import { requireAuth } from '@/lib/require-auth'

export async function GET() {
  const { error } = await requireAuth()
  if (error) return error
  
  const rows = await prisma.scheduleEntry.findMany({
    include: scheduleInclude,
    orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }],
  })
  return jsonOk(rows.map(toScheduleEntry))
}

export async function POST(request: Request) {
  const { dbUser, error } = await requireAuth()
  if (error) return error

  // `days` (optional): the same class on several days, each with its own first date
  const body = await parseJsonBody<ScheduleCreateInput & { days?: { day: string; anchorDate: string }[] }>(request)
  if (!body?.groupId || !body.room || (!body.day && !body.days?.length)) {
    return jsonError('Invalid schedule entry payload')
  }
  if (body.days) {
    const names = body.days.map((d) => d.day)
    const valid = body.days.every((d) =>
      ALL_DAYS.includes(d.day) && /^\d{4}-\d{2}-\d{2}$/.test(d.anchorDate),
    )
    if (!valid || new Set(names).size !== names.length) return jsonError('Invalid days')
  }

  // the teacher comes from the group; the service also checks that
  // a teacher only schedules their own groups
  try {
    const actor = { id: dbUser.id, role: dbUser.role }
    if (body.days) {
      const { days, ...base } = body
      const entries = await createScheduleEntries(
        days.map((d) => ({ ...base, day: d.day, anchorDate: d.anchorDate })),
        actor,
      )
      return jsonOk(entries, 201)
    }
    const entry = await createScheduleEntry(body, actor)
    return jsonOk(entry, 201)
  } catch (e) {
    if (e instanceof ScheduleError) return jsonError(e.message, e.status)
    return serverError(e, 'Failed to save schedule entry')
  }
}
