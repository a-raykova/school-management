// formatting helpers for the edit-history modals (groups, room capacity)

export function formatHistoryDate(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function formatCapacity(capacity: number | null): string {
  return capacity == null ? 'no limit' : String(capacity)
}