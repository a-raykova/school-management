// shared by the API (validation) and the UI (filtering rooms in "Add class")

/** null/undefined = no limit; otherwise a whole number >= 1 */
export function isValidCapacity(v: unknown): v is number | null | undefined {
  return v == null || (Number.isInteger(v) && (v as number) >= 1)
}

/** a room with no capacity set fits any group */
export function roomFitsGroup(roomCapacity: number | null, studentCount: number): boolean {
  return roomCapacity == null || studentCount <= roomCapacity
}