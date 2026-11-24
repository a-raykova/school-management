import { prisma } from '@/lib/prisma'
import { jsonError, jsonOk } from '@/lib/api-response'
import { requireAdmin } from '@/lib/require-admin'
import { toRoomCapacityChange } from '@/lib/mappers'

type RouteContext = { params: Promise<{ id: string }> }

// admin-only: capacity change history of one room, newest first
export async function GET(_request: Request, context: RouteContext) {
  const params = await context.params
  const { error } = await requireAdmin()
  if (error) return error

  const roomId = Number(params.id)
  if (!Number.isInteger(roomId) || roomId <= 0) return jsonError('Invalid room id')

  const rows = await prisma.roomCapacityChange.findMany({
    where: { roomId },
    include: { changedBy: { select: { firstName: true, lastName: true } } },
    orderBy: { createdAt: 'desc' },
  })
  return jsonOk(rows.map(toRoomCapacityChange))
}