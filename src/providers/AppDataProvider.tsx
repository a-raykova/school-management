'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react'
import type { ScheduleCreateInput } from '@/lib/mappers'
import type { DbRoom, EditScopeInput, GroupInput, GroupUpdate, SubstitutionInput } from '@/lib/api-client'
import * as api from '@/lib/api-client'
import type {
  Announcement,
  CurrentUser,
  Fee,
  Payment,
  PaymentMethod,
  ScheduleEntry,
  Student,
  TeacherOption,
  Group,
} from '@/types'
import { computeRooms } from '@/utils/rooms'
import { createClient } from '@/lib/supabase/client'
import { ACCOUNT_DEACTIVATED } from '@/constants'
import { useRouter } from 'next/navigation'

interface AppDataContextValue {
  user: CurrentUser | null
  schedule: ScheduleEntry[]
  announcements: Announcement[]
  students: Student[]
  payments: Payment[]
  fees: Fee[]
  rooms: ReturnType<typeof computeRooms>
  dbRooms: DbRoom[]
  teachersList: TeacherOption[]
  groups: Group[]
  loading: boolean
  error: string | null
  handleAddSchedule: (entry: ScheduleCreateInput, days?: { day: string; anchorDate: string }[]) => Promise<void>
  handleRemoveSchedule: (id: number) => Promise<void>
  handleRemoveOccurrence: (id: number, date: string) => Promise<void>
  handleEditSchedule: (updated: ScheduleEntry, scope?: EditScopeInput) => Promise<void>
  handlePostAnnouncement: (title: string, body: string) => Promise<void>
  handleLogPayment: (
    studentId: number,
    amount: number,
    method: PaymentMethod,
    note?: string,
  ) => Promise<void>
  handleAddFee: (studentId: number, amount: number, note?: string) => Promise<void>
  handleUpdateTeacherRate: (teacherId: number, honorariumRate: number | null) => Promise<void>
  handleAddTeacher: (input: {
    firstName: string
    lastName: string
    email: string
    subtitle?: string | null
    honorariumRate?: number | null
  }) => Promise<void>
  handleUpdateTeacher: (
    id: number,
    changes: {
      firstName?: string
      lastName?: string
      email?: string
      subtitle?: string | null
      isActive?: boolean
      honorariumRate?: number | null
    },
  ) => Promise<void>
  handleDeleteTeacher: (id: number) => Promise<void>
  handleAddRoom: (name: string, color?: string | null, capacity?: number | null) => Promise<void>
  handleUpdateRoom: (
    id: number,
    changes: { name?: string; color?: string | null; isActive?: boolean; capacity?: number | null },
  ) => Promise<void>
  handleDeleteRoom: (id: number) => Promise<void>
  handleAddGroup: (input: GroupInput) => Promise<void>
  handleUpdateGroup: (id: number, changes: GroupUpdate) => Promise<void>
  handleDeleteGroup: (id: number) => Promise<void>
  handleAddSubstitution: (groupId: number, input: SubstitutionInput) => Promise<void>
  handleRemoveSubstitution: (groupId: number, substitutionId: number) => Promise<void>
}

const AppDataContext = createContext<AppDataContextValue | null>(null)

export function AppDataProvider({ children }: { children: ReactNode }) {
  const router = useRouter()

  const [schedule, setSchedule] = useState<ScheduleEntry[]>([])
  const [announcements, setAnnouncements] = useState<Announcement[]>([])
  const [user, setUser] = useState<CurrentUser | null>(null)
  const [students, setStudents] = useState<Student[]>([])
  const [payments, setPayments] = useState<Payment[]>([])
  const [fees, setFees] = useState<Fee[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [rooms, setRooms] = useState(() => computeRooms([], []))
  const [dbRooms, setDbRooms] = useState<DbRoom[]>([])
  const [teachersList, setTeachersList] = useState<TeacherOption[]>([])
  const [groups, setGroups] = useState<Group[]>([])

  const refreshAnnouncements = useCallback(async () => {
    const data = await api.fetchAnnouncements()
    setAnnouncements(data)
  }, [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        setLoading(true)
        setError(null)

        const currentUser = await api.fetchCurrentUser()
        if (cancelled) return
        setUser(currentUser)

        const [scheduleData, announcementsData, teachers, roomsData, groupsData] = await Promise.all([
          api.fetchSchedule(),
          api.fetchAnnouncements(),
          api.fetchTeachers(),
          api.fetchRooms(),
          api.fetchGroups(), //admin: all groups, teacher: only their own
        ])
        if (cancelled) return
        setSchedule(scheduleData)
        setAnnouncements(announcementsData)
        setTeachersList(teachers)
        setDbRooms(roomsData)
        setGroups(groupsData)

        if (currentUser.role === 'admin') {
          const [studentsData, paymentsData, feesData] = await Promise.all([
            api.fetchStudents(),
            api.fetchPayments(),
            api.fetchFees(),
          ])
          if (cancelled) return
          setStudents(studentsData)
          setPayments(paymentsData)
          setFees(feesData)
        }
      } catch (e) {
        if (e instanceof Error && e.message === ACCOUNT_DEACTIVATED) {
          await createClient().auth.signOut()
          router.replace('/sign-in')
          return
        }
        
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Failed to load data')
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [router])

  useEffect(() => {
    const recompute = () => setRooms(computeRooms(schedule, dbRooms))
    recompute()
    const id = setInterval(recompute, 60_000)
    return () => clearInterval(id)
  }, [schedule, dbRooms])

  const runMutation = async (fn: () => Promise<void>) => {
    try {
      setError(null)
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong')
    }
  }

  const runMutationThrowing = async (fn: () => Promise<void>) => {
    setError(null)
    await fn() // no catch on purpose: the caller (the modal) handles the error
  }

  // `days`: the same class on several days at once (all or nothing)
  const handleAddSchedule = (entry: ScheduleCreateInput, days?: { day: string; anchorDate: string }[]) =>
    runMutationThrowing(async () => {
      const created = days && days.length > 0
        ? await api.createScheduleEntries(entry, days)
        : [await api.createScheduleEntry(entry)]
      setSchedule((prev) => [...prev, ...created])
    })

  const handleRemoveSchedule = (id: number) =>
    runMutation(async () => {
      const { result } = await api.deleteScheduleEntry(id)
      if (result === 'ended') {
        // the class stays for its past dates (worked hours), just without future ones
        setSchedule(await api.fetchSchedule())
      } else {
        setSchedule((prev) => prev.filter((e) => e.id !== id))
      }
      await refreshAnnouncements()
    })

  const handleRemoveOccurrence = (id: number, date: string) =>
    runMutation(async () => {
      const updated = await api.addScheduleException(id, date)
      setSchedule((prev) => prev.map((e) => (e.id === id ? updated : e)))
      await refreshAnnouncements()
    })

    const handleEditSchedule = (updated: ScheduleEntry, scope?: EditScopeInput) =>
    runMutationThrowing(async () => {
      const { id, exceptions: _ex, ...input } = updated
      const saved = await api.updateScheduleEntry(id, input, scope)
      if (scope && scope.scope !== 'all') {
        // "only this date" / "this and following" change the old class and add a new one
        setSchedule(await api.fetchSchedule())
      } else {
        setSchedule((prev) => prev.map((e) => (e.id === id ? saved : e)))
      }
      await refreshAnnouncements()
    })

  const handlePostAnnouncement = (title: string, body: string) =>
    runMutation(async () => {
      const created = await api.createAnnouncement(title, body)
      setAnnouncements((prev) => [{ ...created, isNew: true }, ...prev])
    })

  const handleLogPayment = (
    studentId: number,
    amount: number,
    method: PaymentMethod,
    note?: string,
  ) =>
    runMutation(async () => {
      const created = await api.createPayment(studentId, amount, method, note)
      setPayments((prev) => [...prev, created])
    })

  const handleAddFee = (studentId: number, amount: number, note?: string) =>
    runMutation(async () => {
      const created = await api.createFee(studentId, amount, note)
      setFees((prev) => [...prev, created])
    })

  const handleUpdateTeacherRate = (teacherId: number, honorariumRate: number | null) =>
    handleUpdateTeacher(teacherId, { honorariumRate })

  const handleAddTeacher = (input: {
    firstName: string
    lastName: string
    email: string
    subtitle?: string | null
    honorariumRate?: number | null
  }) =>
    runMutation(async () => {
      const created = await api.createTeacher(input)
      setTeachersList((prev) => [...prev, created])
    })

  const handleUpdateTeacher = (
    id: number,
    changes: {
      firstName?: string
      lastName?: string
      email?: string
      subtitle?: string | null
      isActive?: boolean
      honorariumRate?: number | null
    },
  ) =>
    runMutation(async () => {
      const updated = await api.updateTeacher(id, changes)
      setTeachersList((prev) => prev.map((t) => (t.id === id ? updated : t)))
    })

  const handleDeleteTeacher = (id: number) =>
    runMutation(async () => {
      const result = await api.deleteTeacher(id)
      if (result.deleted) {
        setTeachersList((prev) => prev.filter((t) => t.id !== id))
      } else {
        setTeachersList((prev) => prev.map((t) => (t.id === id ? result.teacher : t)))
      }
    })
  
    // throwing variants: the room modal shows the error (e.g. invalid capacity)
  const handleAddRoom = (name: string, color?: string | null, capacity?: number | null) =>
    runMutationThrowing(async () => {
      const created = await api.createRoom(name, color, capacity)
      setDbRooms((prev) => [...prev, created])
    })

  const handleUpdateRoom = (
    id: number,
    changes: { name?: string; color?: string | null; isActive?: boolean; capacity?: number | null },
  ) =>
    runMutationThrowing(async () => {
      const updated = await api.updateRoom(id, changes)
      setDbRooms((prev) => prev.map((r) => (r.id === id ? updated : r)))
    })

  const handleDeleteRoom = (id: number) =>
    runMutation(async () => {
      const result = await api.deleteRoom(id)
      if (result.deleted) {
        setDbRooms((prev) => prev.filter((r) => r.id !== id))
      } else {
        setDbRooms((prev) => prev.map((r) => (r.id === id ? result.room : r)))
      }
    })

    // throwing variants: the group modal shows the error (e.g. duplicate name)
  const handleAddGroup = (input: GroupInput) =>
    runMutationThrowing(async () => {
      const created = await api.createGroup(input)
      setGroups((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)))
    })

  const handleUpdateGroup = (id: number, changes: GroupUpdate) =>
    runMutationThrowing(async () => {
      const updated = await api.updateGroup(id, changes)
      setGroups((prev) => prev.map((g) => (g.id === id ? updated : g)))
      // classes show the group's current name / teacher, so reload them after a rename
      // or after the classes were handed to a new teacher
      if (changes.name !== undefined || changes.moveClassesFrom !== undefined) {
        setSchedule(await api.fetchSchedule())
      }
    })

  const handleDeleteGroup = (id: number) =>
    runMutation(async () => {
      const result = await api.deleteGroup(id)
      if (result.deleted) {
        setGroups((prev) => prev.filter((g) => g.id !== id))
      } else {
        setGroups((prev) => prev.map((g) => (g.id === id ? result.group : g)))
      }
    })

    // substitutions travel with the classes, so the schedule is reloaded too
  const handleAddSubstitution = (groupId: number, input: SubstitutionInput) =>
    runMutationThrowing(async () => {
      const updated = await api.addGroupSubstitution(groupId, input)
      setGroups((prev) => prev.map((g) => (g.id === groupId ? updated : g)))
      setSchedule(await api.fetchSchedule())
    })

  const handleRemoveSubstitution = (groupId: number, substitutionId: number) =>
    runMutationThrowing(async () => {
      const updated = await api.removeGroupSubstitution(groupId, substitutionId)
      setGroups((prev) => prev.map((g) => (g.id === groupId ? updated : g)))
      setSchedule(await api.fetchSchedule())
    })

  const value: AppDataContextValue = {
    user,
    schedule,
    announcements,
    students,
    payments,
    fees,
    rooms,
    dbRooms,
    teachersList,
    groups,
    loading,
    error,
    handleAddSchedule,
    handleRemoveSchedule,
    handleRemoveOccurrence,
    handleEditSchedule,
    handlePostAnnouncement,
    handleLogPayment,
    handleAddFee,
    handleUpdateTeacherRate,
    handleAddRoom,
    handleUpdateRoom,
    handleDeleteRoom,
    handleAddTeacher,
    handleUpdateTeacher,
    handleDeleteTeacher,
    handleAddGroup,
    handleUpdateGroup,
    handleDeleteGroup,
    handleAddSubstitution,
    handleRemoveSubstitution,
  }

  return <AppDataContext.Provider value={value}>{children}</AppDataContext.Provider>
}

export function useAppData() {
  const ctx = useContext(AppDataContext)
  if (!ctx) throw new Error('useAppData must be used within AppDataProvider')
  return ctx
}