import { prisma } from '@/lib/prisma'
import { jsonError, jsonOk, parseJsonBody, serverError } from '@/lib/api-response'
import { requireAdmin } from '@/lib/require-admin'
import { archiveOrDeleteIfUsed } from '@/lib/archive-or-delete'
import { isValidCapacity } from '@/lib/capacity'

type RouteContext = { params: Promise<{ id: string }> }

function parseId(id: string) {
  const n = Number(id)
  return Number.isInteger(n) && n > 0 ? n : null
}

// admin-only: rename a room, recolor it, change its capacity, or restore an archived one.
// Capacity changes are written to RoomCapacityChange (who, when, from → to).
export async function PATCH(request: Request, context: RouteContext) {
  const params = await context.params
  const { dbUser, error } = await requireAdmin()
  if (error) return error

  const roomId = parseId(params.id)
  if (!roomId) return jsonError('Invalid room id')

  const body = await parseJsonBody<{
    name?: string
    color?: string | null
    isActive?: boolean
    capacity?: number | null
  }>(request)
  if (body?.name != null && !body.name.trim()) {
    return jsonError('Room name cannot be empty')
  }
  if (body?.capacity !== undefined && !isValidCapacity(body.capacity)) {
    return jsonError('Capacity must be a whole number of at least 1')
  }

  const existing = await prisma.room.findUnique({ where: { id: roomId } })
  if (!existing) return jsonError('Room not found', 404)

  const newCapacity = body?.capacity === undefined ? existing.capacity : body.capacity
  const capacityChanged = newCapacity !== existing.capacity

  try {
    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.room.update({
        where: { id: roomId },
        data: {
          ...(body?.name != null && { name: body.name.trim() }),
          ...(body?.color !== undefined && { color: body.color?.trim() || null }),
          ...(body?.isActive !== undefined && { isActive: body.isActive }),
          ...(capacityChanged && { capacity: newCapacity }),
        },
      })
      if (capacityChanged) {
        await tx.roomCapacityChange.create({
          data: { roomId, oldCapacity: existing.capacity, newCapacity, changedById: dbUser.id },
        })
      }
      return row
    })
    return jsonOk(updated)
  } catch (e) {
    if (e && typeof e === 'object' && 'code' in e && e.code === 'P2002') {
      return jsonError('A room with that name already exists', 409)
    }
    return serverError(e, 'Failed to update room')
  }
}

// admin-only: delete the room outright if nothing references it,
// otherwise archive it (isActive: false) so existing classes keep working
export async function DELETE(request: Request, context: RouteContext) {
  const params = await context.params
  const { error } = await requireAdmin()
  if (error) return error

  const roomId = parseId(params.id)
  if (!roomId) return jsonError('Invalid room id')

  const existing = await prisma.room.findUnique({ where: { id: roomId } })
  if (!existing) return jsonError('Room not found', 404)

  const result = await archiveOrDeleteIfUsed({
    countWhere: { roomId },
    deleteFn: () => prisma.room.delete({ where: { id: roomId } }),
    archiveFn: () => prisma.room.update({ where: { id: roomId }, data: { isActive: false } }),
  })

  if (result.deleted) return jsonOk({ deleted: true })
  return jsonOk({ deleted: false, archived: true, room: result.row, classCount: result.classCount })
}