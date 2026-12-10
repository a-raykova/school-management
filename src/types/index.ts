export type UserRole = 'admin' | 'teacher'

export interface CurrentUser {
  id: number
  role: UserRole  // 'admin' | 'teacher'
  firstName: string
  lastName: string
  email: string
  initials: string
  subtitle: string
}

export type NavPage =
  | 'dashboard'
  | 'rooms'
  | 'schedule'
  | 'week'
  | 'hours'
  | 'payments'    
  | 'announcements'
  | 'profile'
  | 'manage'
  | 'groups'

export interface Room {
  id: number
  name: string
  free: boolean
  subject?: string
  teacher?: string
  time?: string
}

export type RecurrenceType = 'once' | 'weekly' | 'biweekly' | 'monthly'

export interface ScheduleEntry {
  id: number
  subject: string
  day: string          // 'Monday' … 'Sunday'
  start: string        // 'HH:MM'
  end: string          // 'HH:MM'
  duration: number     // kept for back-compat
  room: string
  teacher: string
  color?: string       // accent color hex/tailwind key
  recurrence: RecurrenceType
  /** ISO date string of the first occurrence – used to anchor recurring events */
  anchorDate: string
  exceptions?: string[]
  /** true = this whole recurring class is paid via honorarium, not salary */
  isOvertime: boolean
  /** group this class is for. null only for old classes created before groups existed */
  groupId: number | null
  /** ISO date of the last possible occurrence. null/undefined = no end */
  endDate?: string | null
  /** substitute teachers of this class's group (date ranges inclusive, ISO dates) */
  substitutions?: ClassSubstitution[]
}

export interface ClassSubstitution {
  from: string    // ISO date
  to: string      // ISO date
  teacher: string // substitute's full name
}


export interface Announcement {
  id: number
  title: string
  body: string
  date: string
  isNew?: boolean
  targetTeacher?: string //if set, only this teacher will see the announcement
  author?: string
}

export type PaymentMethod = 'cash' | 'bankTransfer'
export type PaymentSchedule = 'full' | 'split' // split = two parts

export interface Student {
  id: number
  parentFullName: string
  parentPhone: string
  childFullName: string
  paymentMethod: PaymentMethod
  paymentSchedule: PaymentSchedule
}

export interface Fee {
  id: number
  studentId: number
  date: string    // ISO date string
  amount: number  // always positive
  note?: string   // e.g. "Course fee", "Workbook", "Extra class"
}

export interface Payment {
  id: number
  studentId: number
  amount: number
  date: string
  method: PaymentMethod
  note?: string
}

// for Hours.tsx
export interface TeacherHours {
  name:      string
  workedHours: number   // classes whose date < today
  plannedHours: number   // classes whose date >= today and <= end of month
}

// A teacher as far as the schedule/honorarium admin UI is concerned
export interface TeacherOption {
  id: number
  name: string
  email: string
  subtitle: string | null
  isActive: boolean
  // €/hour paid for overtime classes. null = not set yet by admin.
  honorariumRate: number | null
}

// for Hours.tsx -> Honorariums tab
export interface TeacherHonorarium {
  teacherId: number
  name: string
  workedOvertimeHours: number   // completed overtime classes this month
  rate: number | null           // €/hour, null = not set yet
  total: number | null          // workedOvertimeHours * rate, null if rate not set
}

// a group of children taught together by one teacher
export interface Group {
  id: number
  name: string
  studentCount: number
  teacherId: number
  teacherName: string
  isActive: boolean
  /** current and upcoming substitutions (past ones are in the history) */
  substitutions: GroupSubstitution[]
}

// a temporary substitute teacher for a group, e.g. while the regular teacher is sick
export interface GroupSubstitution {
  id: number
  substituteId: number
  substituteName: string
  startDate: string // ISO date
  endDate: string   // ISO date
  note: string | null
}

export type GroupChangeAction = 'created' | 'updated' | 'archived' | 'restored'

// one entry in a group's edit history
export interface GroupChange {
  id: number
  action: GroupChangeAction
  /** field -> { from, to }, values are already human-readable */
  changes: Record<string, { from: string | number | null; to: string | number | null }>
  changedBy: string | null
  createdAt: string // ISO date-time
}

// one entry in a room's capacity history
export interface RoomCapacityChange {
  id: number
  oldCapacity: number | null
  newCapacity: number | null
  changedBy: string | null
  createdAt: string // ISO date-time
}
