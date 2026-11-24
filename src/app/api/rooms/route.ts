import { prisma } from '@/lib/prisma'
import { jsonError, jsonOk, parseJsonBody, serverError } from '@/lib/api-response'
import { requireAdmin } from '@/lib/require-admin'
import { requireAuth } from '@/lib/require-auth'
import { isValidCapacity } from '@/lib/capacity'

export async function GET() {
  const { error } = await requireAuth()
  if (error) return error

  const rooms = await prisma.room.findMany({ orderBy: { name: 'asc' } })
  return jsonOk(rooms)
}

export async function POST(request: Request) {
  const { dbUser, error } = await requireAdmin()
  if (error) return error

  const body = await parseJsonBody<{ name: string; color?: string | null; capacity?: number | null }>(request)
  if (!body?.name?.trim()) {
    return jsonError('Room name is required')
  }
  if (!isValidCapacity(body.capacity)) {
    return jsonError('Capacity must be a whole number of at least 1')
  }
  const capacity = body.capacity ?? null

  try {
    const room = await prisma.$transaction(async (tx) => {
      const created = await tx.room.create({
        data: {
          name: body.name.trim(),
          color: body.color?.trim() || null,
          capacity,
        },
      })
      // first history entry: "not set → N"
      if (capacity !== null) {
        await tx.roomCapacityChange.create({
          data: { roomId: created.id, oldCapacity: null, newCapacity: capacity, changedById: dbUser.id },
        })
      }
      return created
    })
    return jsonOk(room, 201)
  } catch (e) {
    // P2002 = Prisma's unique constraint violation code — Room.name is @unique
    if (e && typeof e === 'object' && 'code' in e && e.code === 'P2002') {
      return jsonError('A room with that name already exists', 409)
    }
    return serverError(e, 'Failed to create room')
  }
}