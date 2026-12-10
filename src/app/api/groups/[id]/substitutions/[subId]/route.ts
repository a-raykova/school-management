import { prisma } from '@/lib/prisma'
import { jsonError, jsonOk } from '@/lib/api-response'
import { requireAdmin } from '@/lib/require-admin'
import { groupInclude, todayDateOnly } from '@/lib/db-helpers'
import { toGroup } from '@/lib/mappers'
import { formatDateRange, teacherLabel } from '@/lib/group-service'

type RouteContext = { params: Promise<{ id: string; subId: string }> }

// admin-only: stop a substitution (e.g. the teacher came back early or it was a mistake).
// - not started yet (or starts today) → deleted, the classes go back to the regular teacher
// - already running → ended yesterday, so days the substitute already taught stay theirs
//   (their worked hours don't change) and from today the regular teacher is back
export async function DELETE(_request: Request, context: RouteContext) {
  const params = await context.params
  const { dbUser, error } = await requireAdmin()
  if (error) return error

  const groupId = Number(params.id)
  const subId = Number(params.subId)
  if (!Number.isInteger(groupId) || groupId <= 0 || !Number.isInteger(subId) || subId <= 0) {
    return jsonError('Invalid id')
  }

  const sub = await prisma.groupSubstitution.findFirst({
    where: { id: subId, groupId },
    include: {
      substitute: { select: { id: true, firstName: true, lastName: true } },
      group: { select: { name: true } },
    },
  })
  if (!sub) return jsonError('Substitution not found', 404)

  const range = formatDateRange(
    sub.startDate.toISOString().slice(0, 10),
    sub.endDate.toISOString().slice(0, 10),
  )

  const today = todayDateOnly()
  const alreadyStarted = sub.startDate < today
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000)
  const yesterdayISO = yesterday.toISOString().slice(0, 10)

  const updated = await prisma.$transaction(async (tx) => {
    if (alreadyStarted) {
      await tx.groupSubstitution.update({ where: { id: subId }, data: { endDate: yesterday } })
    } else {
      await tx.groupSubstitution.delete({ where: { id: subId } })
    }
    const name = teacherLabel(sub.substitute)
    await tx.groupChange.create({
      data: {
        groupId,
        action: 'UPDATED',
        changedById: dbUser.id,
        changes: {
          substitute: alreadyStarted
            ? {
                from: `${name} · ${range}`,
                to: `${name} · ${formatDateRange(sub.startDate.toISOString().slice(0, 10), yesterdayISO)} (ended early)`,
              }
            : { from: `${name} · ${range}`, to: null },
        },
      },
    })
    await tx.announcement.create({
      data: {
        title: `Substitution ${alreadyStarted ? 'ended' : 'cancelled'}: ${sub.group.name}`,
        body: alreadyStarted
          ? `From today you no longer need to teach ${sub.group.name} — the regular teacher is back.`
          : `You no longer need to teach ${sub.group.name} on ${range}.`,
        targetTeacherId: sub.substitute.id,
        authorId: dbUser.id,
      },
    })
    return tx.group.findUniqueOrThrow({ where: { id: groupId }, include: groupInclude() })
  })

  return jsonOk(toGroup(updated))
}
