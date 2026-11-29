import { prisma } from '@/lib/prisma'
import { jsonError, jsonOk } from '@/lib/api-response'
import { requireAdmin } from '@/lib/require-admin'
import { toGroupChange } from '@/lib/mappers'

type RouteContext = { params: Promise<{ id: string }> }

// admin-only: full edit history of one group, newest first
export async function GET(_request: Request, context: RouteContext) {
  const params = await context.params
  const { error } = await requireAdmin()
  if (error) return error

  const groupId = Number(params.id)
  if (!Number.isInteger(groupId) || groupId <= 0) return jsonError('Invalid group id')

  const rows = await prisma.groupChange.findMany({
    where: { groupId },
    include: { changedBy: { select: { firstName: true, lastName: true } } },
    orderBy: { createdAt: 'desc' },
  })
  return jsonOk(rows.map(toGroupChange))
}
