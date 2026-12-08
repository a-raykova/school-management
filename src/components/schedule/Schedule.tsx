'use client'

import { useState, useMemo, useEffect } from 'react'
import { ScheduleEntry, RecurrenceType, CurrentUser, TeacherOption, Group } from '@/types'
import { roomFitsGroup } from '@/lib/capacity'
import Modal, { ModalFooter } from '@/components/layout/Modal'
import { ALL_DAYS, DAY_SHORT, RECURRENCE_LABELS, inputCls, labelCls } from '@/constants'
import { toISO } from '@/utils/date'
import { getWeekStart, addDays, addWeeks, dateForDayInWeek, entryOccursInWeek, isSameDay, getMonthTabs } from '@/utils/schedule'

/* ─────────────────────────── constants ─────────────────────────── */

const HOURS = Array.from({ length: 14 }, (_, i) => String(i + 7).padStart(2, '0'))   // 07–20
const MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0')) // 00–55

// all schedule constants are moved to /constants/index.ts
/* ─────────────────────────── helpers ───────────────────────────── */

// helper for locking event edit and remove when 5 minutes before event
function isEditLocked(entry: ScheduleEntry, today: Date, weekStart: Date, now: Date): boolean {
  const classDate = dateForDayInWeek(weekStart, entry.day)
  if (!isSameDay(classDate, today)) return false

  const [h, m] = entry.start.split(':').map(Number)
  const classStart = new Date(today)
  classStart.setHours(h, m, 0, 0)

  return now.getTime() >= classStart.getTime() - 5 * 60 * 1000
}

function TimeSelect({ value, onChange, className, min }: { value: string; onChange: (v: string) => void; className?: string; min?: string }) {
  const [h = '', m = ''] = value ? value.split(':') : []
  const [minH = '', minM = ''] = min ? min.split(':') : []              
  const hours = HOURS.filter(x => !minH || x >= minH)       
  const minutes = MINUTES.filter(x => !minH || h !== minH || x > minM)             
  return (
    <div className="flex items-center gap-1">
      <select value={h} onChange={e => onChange(`${e.target.value}:${m || '00'}`)} className={className}>
        <option value="" disabled>HH</option>
        {hours.map(x => <option key={x}>{x}</option>)}
      </select>
      <span>:</span>
      <select value={m} onChange={e => onChange(`${h || '07'}:${e.target.value}`)} className={className}>
        <option value="" disabled>MM</option>
        {minutes.map(x => <option key={x}>{x}</option>)}
      </select>
    </div>
  )
}


// function hasRoomConflict(
//   schedule: ScheduleEntry[],
//   form: typeof blankForm,
//   weekStart: Date,
//   editingId?: number,
// ): { entry: ScheduleEntry; clashDate: string } | null {
//   const [cs, ce] = [form.start, form.end].map(t => {
//     const [h, m] = t.split(':').map(Number)
//     return h * 60 + m
//   })

//   const weeks = Array.from({ length: 52 }, (_, i) => addWeeks(weekStart, i))

//   for (const entry of schedule) {
//     if (entry.id === editingId)   continue
//     if (entry.room !== form.room) continue
//     if (entry.day  !== form.day)  continue

//     const [es, ee] = [entry.start, entry.end].map(t => {
//       const [h, m] = t.split(':').map(Number)
//       return h * 60 + m
//     })

//     if (!(cs < ee && ce > es)) continue

//     const candidate = {
//       id:         -1,
//       subject:    form.subject,
//       duration:   0,
//       teacher:    form.teacher,
//       day:        form.day,
//       start:      form.start,
//       end:        form.end,
//       room:       form.room,
//       recurrence: form.recurrence,
//       anchorDate: toISO(dateForDayInWeek(weekStart, form.day)),
//       exceptions: [],
//       isOvertime: form.isOvertime,
//     } as ScheduleEntry

//     const clashWeek = weeks.find(w =>
//       entryOccursInWeek(entry, w) && entryOccursInWeek(candidate, w)
//     )

//     if (clashWeek) {
//       const clashDate = dateForDayInWeek(clashWeek, entry.day)
//       return {
//         entry,
//         clashDate: clashDate.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }),
//       }
//     }
//   }
//   return null
// }

/* ─────────────────────────── types ─────────────────────────────── */
 
interface ScheduleProps {
  schedule: ScheduleEntry[]
  onAdd: (entry: Omit<ScheduleEntry, 'id'>, days?: { day: string; anchorDate: string }[]) => Promise<void>
  onRemove: (id: number) => void
  onRemoveOccurrence: (id: number, date: string) => void 
  onEdit: (entry: ScheduleEntry) => Promise<void>
  user:     CurrentUser
  teachers: TeacherOption[]
  rooms:    { id: number; name: string; color: string | null; isActive: boolean; capacity: number | null }[]
  /** admin: all groups, teacher: only their own (filtered by the API) */
  groups:   Group[]
}

const blankForm = {
  groupId:    '' as string,   // '' = no group (only allowed when editing an old class)
  subject:    '',             // kept only for old classes created before groups existed
  days:       ['Monday'] as string[], // when editing there's always exactly one
  start:      '09:00',
  end:        '10:30',
  room:       '',
  teacher:    '',
  recurrence: 'weekly' as RecurrenceType,
  isOvertime: false,
}

/* ─────────────────────────── component ─────────────────────────── */

export default function Schedule({ schedule, onAdd, onRemove, onRemoveOccurrence, onEdit, user, teachers, rooms, groups }: ScheduleProps) {
  const today     = useMemo(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d }, [])
  const monthTabs = useMemo(() => getMonthTabs(today), [today])

  const [weekStart,      setWeekStart]      = useState<Date>(() => getWeekStart(today))
  const [modalOpen,      setModalOpen]      = useState(false)
  const [editEntry,      setEditEntry]      = useState<ScheduleEntry | null>(null)
  const [form,           setForm]           = useState(blankForm)
  const [deleteConfirm,  setDeleteConfirm]  = useState<{ id: number; date: string } | null>(null)
  const [activeRooms,    setActiveRooms]    = useState<Set<string>>(new Set())
  const [activeTeachers, setActiveTeachers] = useState<Set<string>>(new Set())
  // for taking the time now for the 5 minute lock 
  const [now, setNow] = useState(() => new Date())

  //for room overlapping error
  const [roomError, setRoomError] = useState<string | null>(null)

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(id)
  }, [])

  const canEdit = (entry: ScheduleEntry, date: Date) => {
    if (user.role === 'admin') return true
    if (entry.teacher !== `${user.firstName} ${user.lastName}`) return false
    return !isEditLocked(entry, date, getWeekStart(date), now)
  }

  const usedRooms = useMemo(() => rooms.filter(r => schedule.some(e => e.room === r.name)).map(r => r.name), [schedule, rooms])
  const usedTeachers = useMemo(() => teachers.filter(t => schedule.some(e => e.teacher === t.name)).map(t => t.name), [schedule, teachers])
  const hasActiveFilters = activeRooms.size > 0 || activeTeachers.size > 0

  const clearRooms    = () => setActiveRooms(new Set())
  const clearTeachers = () => setActiveTeachers(new Set())

  const weekDays = useMemo(() =>
    ALL_DAYS.map((name, i) => ({ name, short: DAY_SHORT[i], date: addDays(weekStart, i) })),
  [weekStart])

  const activeMonthIdx = useMemo(() => {
    const mid = addDays(weekStart, 3)
    return monthTabs.findIndex(m => m.getMonth() === mid.getMonth() && m.getFullYear() === mid.getFullYear())
  }, [weekStart, monthTabs])

  const weekEntries = useMemo(() =>
    ALL_DAYS.map(day => ({
      day,
      items: schedule
        .filter(e => {
          if (e.day !== day) return false
          if (!entryOccursInWeek(e, weekStart)) return false
          if (activeRooms.size > 0    && !activeRooms.has(e.room))       return false
          if (activeTeachers.size > 0 && !activeTeachers.has(e.teacher)) return false
          return true
        })
        .sort((a, b) => a.start.localeCompare(b.start)),
    })),
  [schedule, weekStart, activeRooms, activeTeachers])

  const weekLabel = useMemo(() => {
    const end = addDays(weekStart, 6)
    const sM  = weekStart.toLocaleDateString('en-GB', { month: 'short' })
    const eM  = end.toLocaleDateString('en-GB',       { month: 'short' })
    const sD  = weekStart.getDate()
    const eD  = end.getDate()
    return sM === eM
      ? `${sD} – ${eD} ${sM} ${end.getFullYear()}`
      : `${sD} ${sM} – ${eD} ${eM} ${end.getFullYear()}`
  }, [weekStart])

  /* ── group / room capacity helpers for the modal ── */
  const selectedGroup = groups.find(g => String(g.id) === form.groupId) ?? null

  // early warning in the modal: is this teacher already teaching at that time
  // on that day (in the week on screen)? The server checks every week anyway.
  const formTeacher = selectedGroup
    ? (editEntry && editEntry.groupId === selectedGroup.id ? editEntry.teacher : selectedGroup.teacherName)
    : (user.role === 'admin' ? form.teacher : `${user.firstName} ${user.lastName}`)
  const teacherClash = (() => {
    if (!modalOpen || !formTeacher || !form.start || !form.end || form.end <= form.start) return null
    for (const day of form.days) {
      const date = dateForDayInWeek(weekStart, day)
      const entry = schedule.find(e =>
        e.id !== editEntry?.id &&
        e.day === day &&
        e.start < form.end && e.end > form.start &&
        entryOccursInWeek(e, weekStart) &&
        e.teacher === formTeacher,
      )
      if (entry) return { entry, date }
    }
    return null
  })()

  // add: tick any number of days. edit: a class lives on one day, so ticking moves it
  const toggleDay = (day: string) => {
    if (editEntry) {
      setForm({ ...form, days: [day] })
    } else {
      const days = form.days.includes(day) ? form.days.filter(d => d !== day) : [...form.days, day]
      // keep Monday → Sunday order
      setForm({ ...form, days: ALL_DAYS.filter(d => days.includes(d)) })
    }
    setRoomError(null)
  }

  // rooms offered in the modal: active rooms big enough for the selected group,
  // plus the class's current room when editing (so the select never shows blank)
  const roomOptions = rooms.filter(r =>
    (r.isActive && (!selectedGroup || roomFitsGroup(r.capacity, selectedGroup.studentCount))) ||
    r.name === form.room,
  )
  const selectedRoom = rooms.find(r => r.name === form.room) ?? null
  const selectedRoomTooSmall =
    !!selectedGroup && !!selectedRoom && !roomFitsGroup(selectedRoom.capacity, selectedGroup.studentCount)

  const firstFittingRoom = (group: Group | null) =>
    rooms.find(r => r.isActive && (!group || roomFitsGroup(r.capacity, group.studentCount)))?.name ?? ''

  const handleGroupChange = (groupId: string) => {
    const group = groups.find(g => String(g.id) === groupId) ?? null
    const currentRoom = rooms.find(r => r.name === form.room)
    const keepRoom = !!currentRoom && currentRoom.isActive &&
      (!group || roomFitsGroup(currentRoom.capacity, group.studentCount))
    setForm({
      ...form,
      groupId,
      teacher: group?.teacherName ?? form.teacher,
      room: keepRoom ? form.room : firstFittingRoom(group),
    })
    setRoomError(null)
  }

  const openAdd = () => {
    setEditEntry(null)
    const firstGroup = groups.find(g => g.isActive) ?? null
    setForm({
      ...blankForm,
      groupId: firstGroup ? String(firstGroup.id) : '',
      room:    firstFittingRoom(firstGroup),
      teacher: firstGroup?.teacherName ?? (user.role === 'admin' ? '' : `${user.firstName} ${user.lastName}`),
    })
    setRoomError(null)
    setModalOpen(true)
  }

  const openEdit = (entry: ScheduleEntry) => {
    setEditEntry(entry)
    setRoomError(null)
    setForm({
      groupId:    entry.groupId != null ? String(entry.groupId) : '',
      subject:    entry.subject,
      days:       [entry.day],
      start:      entry.start,
      end:        entry.end,
      room:       entry.room,
      teacher: user.role === 'admin' ? entry.teacher : `${user.firstName} ${user.lastName}`,
      recurrence: entry.recurrence,
      isOvertime: entry.isOvertime,
    })
    setModalOpen(true)
  }

  const closeModal = () => { setModalOpen(false); setEditEntry(null); setRoomError(null) }

  // first date of a new class on `day`: that day in the week on screen, or, if it's
  // already in the past, the next one (a class starting in the past would count as
  // already-worked hours)
  const firstDateFrom = (day: string) => {
    const date = dateForDayInWeek(weekStart, day)
    const today = new Date(); today.setHours(0, 0, 0, 0)
    while (date < today) date.setDate(date.getDate() + 7)
    return toISO(date)
  }

  const handleSave = async () => {
    // old classes (created before groups) may be saved without a group; new ones may not
    const isLegacyEdit = !!editEntry && editEntry.groupId === null && form.groupId === ''
    if (!selectedGroup && !isLegacyEdit) { setRoomError('Please choose a group'); return }
    if (!form.room) { setRoomError('No room is big enough for this group'); return }
    if (form.days.length === 0) { setRoomError('Please tick at least one day'); return }
    if (selectedRoomTooSmall) {
      setRoomError(`"${selectedRoom!.name}" fits ${selectedRoom!.capacity} children, but the group has ${selectedGroup!.studentCount}. Please choose another room.`)
      return
    }

    const [sh, sm] = form.start.split(':').map(Number)
    const [eh, em] = form.end.split(':').map(Number)
    const durationH = Math.max(0.5, (eh * 60 + em - sh * 60 - sm) / 60)

    // the group decides the teacher and the subject (the server enforces this too)
    const teacher = selectedGroup
      ? (editEntry && editEntry.groupId === selectedGroup.id ? editEntry.teacher : selectedGroup.teacherName)
      : (user.role === 'admin' ? form.teacher : `${user.firstName} ${user.lastName}`)

    const base = {
      groupId: selectedGroup?.id ?? null,
      subject: selectedGroup?.name ?? form.subject.trim(),
      day: form.days[0],
      start: form.start,
      end: form.end,
      duration: durationH,
      room: form.room,
      teacher,
      color: rooms.find(r => r.name === form.room)?.color ?? '#3b82f6',
      recurrence: form.recurrence,
      anchorDate: editEntry?.anchorDate ?? firstDateFrom(form.days[0]),
      isOvertime: form.isOvertime,
    }

    setRoomError(null)
    if (teacherClash) return // the warning is already shown

    try {
      if (editEntry) {
        await onEdit({ ...base, id: editEntry.id })
      } else {
        // one class per ticked day, each starting on that day of the week on screen
        await onAdd(base, form.days.map(day => ({ day, anchorDate: firstDateFrom(day) })))
      }
      closeModal()
    } catch (e) {
      setRoomError(e instanceof Error ? e.message : 'Failed to save class')
    }
  }

  const confirmDelete = (id: number) => { onRemove(id); setDeleteConfirm(null) }

  const confirmDeleteOccurrence = (id: number, date: string) => {
  onRemoveOccurrence(id, date)  // ← was: onEdit({ ...entry, exceptions: [...] })
  setDeleteConfirm(null)
}

  const filterSelectCls =
    'appearance-none pl-3 pr-7 py-1.5 rounded-lg bg-gray-100 text-gray-600 text-[12px] ' +
    'font-medium border-0 focus:outline-none focus:ring-1 focus:ring-gray-300 cursor-pointer'

  return (
    <div className="h-full flex flex-col">

      {/* header */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <h1 className="text-[18px] font-semibold text-black">My Schedule</h1>

        <div className="flex flex-wrap items-center gap-2">
          {/* Room filter */}
          {usedRooms.length > 0 && (
            <div className="relative">
              <select
                className={filterSelectCls}
                value={activeRooms.size === 1 ? [...activeRooms][0] : ''}
                onChange={e => e.target.value === '' ? clearRooms() : setActiveRooms(new Set([e.target.value]))}
              >
                <option value="">All rooms</option>
                {usedRooms.map(r => <option key={r} value={r}>{r}</option>)}
              </select>
              <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 text-[10px]">▾</span>
            </div>
          )}

          {/* Teacher filter */}
          {usedTeachers.length > 0 && (
            <div className="relative">
              <select
                className={filterSelectCls}
                value={activeTeachers.size === 1 ? [...activeTeachers][0] : ''}
                onChange={e => e.target.value === '' ? clearTeachers() : setActiveTeachers(new Set([e.target.value]))}
              >
                <option value="">All teachers</option>
                {usedTeachers.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
              <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 text-[10px]">▾</span>
            </div>
          )}

          <button
            onClick={openAdd}
            className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[#3b82f6] text-white text-[12px] font-semibold hover:bg-blue-500 transition-colors shadow-md"
          >
            <span className="text-[16px] leading-none">+</span>
            <span className="hidden sm:inline">Add class</span>
            <span className="sm:hidden">Add</span>
          </button>
        </div>
      </div>

      {/* calendar shell */}
      <div className="flex-1 rounded-xl overflow-hidden border border-gray-200 bg-white flex flex-col" style={{ minHeight: 0 }}>

        {/* month tabs */}
        <div className="flex items-center gap-1 px-3 pt-3 pb-2 border-b border-gray-200 overflow-x-auto">
          {monthTabs.map((m, i) => (
            <button
              key={i}
              onClick={() => setWeekStart(getWeekStart(new Date(m.getFullYear(), m.getMonth(), 15)))}
              className={`px-3 py-1 rounded-md text-[12px] font-semibold shrink-0 transition-colors ${
                i === activeMonthIdx
                  ? 'bg-[#3b82f6] text-white'
                  : 'text-gray-500 hover:text-gray-900 hover:bg-gray-100'
              }`}
            >
              {m.toLocaleDateString('en-GB', { month: 'short', year: '2-digit' })}
            </button>
          ))}
        </div>

        {/* week nav */}
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-gray-200">
          <button onClick={() => setWeekStart(w => addWeeks(w, -1))} className="w-7 h-7 flex items-center justify-center rounded-lg text-gray-600 hover:bg-gray-100 transition-colors text-[14px]">‹</button>
          <span className="text-[13px] font-semibold text-gray-800 tracking-wide">{weekLabel}</span>
          <button onClick={() => setWeekStart(w => addWeeks(w, 1))}  className="w-7 h-7 flex items-center justify-center rounded-lg text-gray-600 hover:bg-gray-100 transition-colors text-[14px]">›</button>
        </div>

        {/* day rows */}
        <div className="flex-1 overflow-y-auto divide-y divide-gray-200">
          {weekDays.map(({ name, short, date }) => {
            const isToday  = isSameDay(date, today)
            const dayItems = weekEntries.find(e => e.day === name)?.items ?? []
            return (
              <div key={name} className="flex min-h-14">
                <div className={`w-12 sm:w-16 shrink-0 flex flex-col items-center justify-center py-3 gap-0.5 border-r border-gray-200 ${isToday ? 'bg-blue-50' : ''}`}>
                  <span className={`text-[10px] font-semibold uppercase tracking-wider ${isToday ? 'text-[#3b82f6]' : 'text-gray-500'}`}>{short}</span>
                  <span className={`text-[17px] font-bold leading-none ${isToday ? 'text-[#3b82f6]' : 'text-gray-800'}`}>{date.getDate()}</span>
                </div>
                <div className="flex-1 flex flex-col gap-1.5 px-3 py-2 justify-center">
                  {dayItems.length === 0 ? (
                    <span className="text-[12px] text-gray-400 italic">
                      {hasActiveFilters ? 'No matching classes' : 'No classes'}
                    </span>
                  ) : (
                    dayItems.map(entry => (
                      <EventChip
                        key={entry.id}
                        entry={entry}
                        date={date}
                        canEdit={canEdit(entry, date)}
                        locked={user.role !== 'admin' && isEditLocked(entry, date, getWeekStart(date), now)} 
                        onEdit={() => openEdit(entry)}
                        onDelete={() => setDeleteConfirm({ id: entry.id, date: toISO(date) })}
                      />
                    ))
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* Add/Edit Modal */}
      <Modal isOpen={modalOpen} onClose={closeModal} title={editEntry ? 'Edit class' : 'Add class to schedule'}>
        <div className="space-y-3">
          <div>
            <label className={labelCls}>Subject / Group</label>
            {groups.filter(g => g.isActive).length === 0 && form.groupId === '' && !editEntry ? (
              <p className="text-[12px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                {user.role === 'admin'
                  ? 'There are no groups yet. Create one in the Groups section first.'
                  : 'You have no groups yet. Ask an admin to create one for you.'}
              </p>
            ) : (
              <select value={form.groupId} onChange={e => handleGroupChange(e.target.value)} className={inputCls}>
                {form.groupId === '' && (
                  <option value="">
                    {editEntry?.groupId === null ? `${form.subject} (no group)` : 'Choose a group'}
                  </option>
                )}
                {groups
                  .filter(g => g.isActive || String(g.id) === form.groupId)
                  .map(g => (
                    <option key={g.id} value={g.id}>
                      {g.name} · {g.studentCount} children{!g.isActive ? ' (archived)' : ''}
                    </option>
                  ))}
              </select>
            )}
          </div>
          <div>
            <label className={labelCls}>{editEntry ? 'Day of week' : 'Days of week'}</label>
            <div className="flex flex-wrap gap-1.5">
              {ALL_DAYS.map(d => {
                const checked = form.days.includes(d)
                return (
                  <label
                    key={d}
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[12px] cursor-pointer select-none transition-colors ${
                      checked ? 'bg-blue-50 border-blue-300 text-blue-800' : 'border-gray-200 text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleDay(d)}
                      className="accent-blue-600"
                    />
                    {d.slice(0, 3)}
                  </label>
                )
              })}
            </div>
            {!editEntry && form.days.length > 1 && (
              <p className="text-[11px] text-gray-500 mt-1">
                {form.days.length} classes will be created – one for each ticked day.
              </p>
            )}
            {editEntry && (
              <p className="text-[11px] text-gray-400 mt-1">
                Ticking another day moves this class. To add more days, create a new class.
              </p>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <div>
              <label className={labelCls}>Start time</label>
              <TimeSelect value={form.start} onChange={v => { setForm({ ...form, start: v, end: form.end > v ? form.end : '' }); setRoomError(null) }} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>End time</label>
              <TimeSelect value={form.end} min={form.start} onChange={v => { setForm({ ...form, end: v }); setRoomError(null) }} className={inputCls} />
            </div>
          </div>
          <div>
            <label className={labelCls}>Room</label>
            {roomOptions.length === 0 ? (
              <p className="text-[12px] text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                No room is big enough for {selectedGroup ? `${selectedGroup.studentCount} children` : 'this group'}.
              </p>
            ) : (
              <select value={form.room} onChange={e => { setForm({ ...form, room: e.target.value }); setRoomError(null) }} className={inputCls}>
                {form.room === '' && <option value="" disabled>Choose a room</option>}
                {roomOptions.map(r => {
                  const tooSmall = !!selectedGroup && !roomFitsGroup(r.capacity, selectedGroup.studentCount)
                  return (
                    <option key={r.name} value={r.name}>
                      {r.name} · {r.capacity != null ? `capacity ${r.capacity}` : 'no capacity set'}
                      {!r.isActive ? ' (archived)' : ''}{tooSmall ? ' (too small)' : ''}
                    </option>
                  )
                })}
              </select>
            )}
            {selectedRoom && (
              <p className={`mt-1 text-[11px] ${selectedRoomTooSmall ? 'text-red-600' : 'text-gray-500'}`}>
                Room capacity: {selectedRoom.capacity ?? 'not set'}
                {selectedGroup && ` · Group: ${selectedGroup.studentCount} children`}
              </p>
            )}
          </div>
          <div>
            <label className={labelCls}>Teacher</label>
            {selectedGroup ? (
              // the group decides the teacher (an existing class of the same group keeps its own)
              <div className={`${inputCls} bg-gray-50 text-gray-500 cursor-not-allowed`}>
                {editEntry && editEntry.groupId === selectedGroup.id ? editEntry.teacher : selectedGroup.teacherName}
              </div>
            ) : user.role === 'admin' ? (
              <select value={form.teacher} onChange={e => setForm({ ...form, teacher: e.target.value })} className={inputCls}>
                {teachers
                  .filter(t => t.isActive || t.name === form.teacher)
                  .map(t => (
                    <option key={t.name} value={t.name}>
                      {t.name}{!t.isActive ? ' (archived)' : ''}
                    </option>
                  ))}
              </select>
            ) : (
              <div className={`${inputCls} bg-gray-50 text-gray-500 cursor-not-allowed`}>
                {`${user.firstName} ${user.lastName}`}
              </div>
            )}
          </div>
          <div>
            <label className={labelCls}>Repeat</label>
            <select value={form.recurrence} onChange={e => setForm({ ...form, recurrence: e.target.value as RecurrenceType })} className={inputCls}>
              {(Object.entries(RECURRENCE_LABELS) as [RecurrenceType, string][]).map(([v, l]) => (
                <option key={v} value={v}>{l}</option>
              ))}
            </select>
          </div>
{/* overtime is paid as honorarium, so only an admin sets it */}
          {user.role === 'admin' && (
                    <label className="flex items-start gap-2.5 px-3 py-2.5 rounded-lg bg-amber-50 border border-amber-200 cursor-pointer">
            <input
              type="checkbox"
              checked={form.isOvertime}
              onChange={e => setForm({ ...form, isOvertime: e.target.checked })}
              className="mt-0.5"
            />
            <span>
              <span className="block text-[12px] font-medium text-amber-800">
                This class is overtime
              </span>
            </span>
          </label>
          )}
        </div>
        {teacherClash && !roomError && (
          <div className="flex items-start mt-4 gap-2 px-3 py-2.5 rounded-lg bg-red-50 border border-red-200 text-red-700">
            <span className="text-[13px] shrink-0">⚠️</span>
            <span className="text-[12px] leading-snug">
              {formTeacher} already has a class at this time on{' '}
              {teacherClash.date.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}:{' '}
              &quot;{teacherClash.entry.subject}&quot; {teacherClash.entry.start}–{teacherClash.entry.end} ({teacherClash.entry.room}).
              Choose another time.
            </span>
          </div>
        )}
        {roomError && (
          <div className="flex items-start mt-4 gap-2 px-3 py-2.5 rounded-lg bg-red-50 border border-red-200 text-red-700">
            <span className="text-[13px] shrink-0">⚠️</span>
            <span className="text-[12px] leading-snug">{roomError}</span>
          </div>
        )}
        <ModalFooter onCancel={closeModal} onConfirm={handleSave} confirmLabel={editEntry ? 'Save changes' : 'Add class'} />
      </Modal>

      {/* Delete confirm */}
      {deleteConfirm !== null && (() => {
        const entry       = schedule.find(e => e.id === deleteConfirm.id)
        const isRecurring = entry?.recurrence !== 'once'
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={() => setDeleteConfirm(null)}>
            <div className="bg-white rounded-xl border border-gray-200 p-5 w-85" onClick={e => e.stopPropagation()}>
              <p className="text-[14px] font-semibold text-gray-800 mb-1">Remove class</p>
              {isRecurring ? (
                <>
                  <p className="text-[12px] text-gray-500 mb-4">This is a recurring event. What would you like to remove?</p>
                  <div className="flex flex-col gap-2">
                    <button
                      onClick={() => confirmDeleteOccurrence(deleteConfirm.id, deleteConfirm.date)}
                      className="w-full px-3.5 py-2 bg-amber-50 border border-amber-300 text-amber-800 rounded-lg text-[12px] font-medium hover:bg-amber-100 transition-colors text-left"
                    >
                      📅 Only this occurrence
                      <span className="block text-[11px] text-amber-600 font-normal mt-0.5">Removes just {deleteConfirm.date}</span>
                    </button>
                    <button
                      onClick={() => confirmDelete(deleteConfirm.id)}
                      className="w-full px-3.5 py-2 bg-red-50 border border-red-300 text-red-700 rounded-lg text-[12px] font-medium hover:bg-red-100 transition-colors text-left"
                    >
                      🗑️ All occurrences
                      <span className="block text-[11px] text-red-500 font-normal mt-0.5">Permanently removes this recurring class</span>
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-[12px] text-gray-500 mb-4">Remove this single-occuring class from the schedule?</p>
                  <div className="flex justify-center gap-2">
                    <button onClick={() => confirmDelete(deleteConfirm.id)} className="px-3.5 py-1.5 bg-red-600/80 text-white rounded-lg text-[12px] font-medium hover:bg-red-600 transition-colors">Remove</button>
                  </div>
                </>
              )}
              <button onClick={() => setDeleteConfirm(null)} className="mt-3 w-full text-center text-[11px] text-gray-400 hover:text-gray-600">
                Cancel
              </button>
            </div>
          </div>
        )
      })()}
    </div>
  )
}

/* ─────────────────── EventChip ─────────────────── */

function EventChip({
  entry,
  date,
  onEdit,
  onDelete,
  canEdit,
  locked,
}: {
  entry:    ScheduleEntry
  date:     Date
  onEdit:   () => void
  onDelete: () => void
  canEdit:  boolean
  locked?: boolean
}) {
  const color   = entry.color ?? '#3b82f6'
  const recIcon = entry.recurrence !== 'once'

  return (
    <div
      className={`flex items-center gap-2 rounded-lg px-2.5 py-2 transition-all group ${
        canEdit ? 'cursor-pointer hover:brightness-110' : 'cursor-default'
      }`}
      style={{ backgroundColor: `${color}18`, borderLeft: `3px solid ${color}` }}
      onClick={canEdit ? onEdit : undefined}
    >
      <div className="shrink-0 min-w-22">
        <span className="text-[12px] font-semibold text-gray-800">{entry.start} – {entry.end}</span>
      </div>
      <div className="w-px h-6 bg-gray-200 shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="text-[13px] font-semibold text-gray-900 truncate">{entry.subject}</span>
          {recIcon && <span className="text-[11px] text-gray-400 shrink-0">↻ {entry.recurrence}</span>}
          {entry.isOvertime && (
            <span title="Overtime — paid via honorarium" className="text-[10px] font-medium text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded shrink-0">
              💰 overtime
            </span>
          )}
          {locked && <span title="Editing locked — class starting soon" className="text-[10px] text-gray-400 shrink-0">🔒</span>}
        </div>
        <div className="flex items-center gap-3 mt-0.5 flex-wrap">
          <span className="text-[11px] text-gray-500">📍 {entry.room}</span>
          <span className="hidden sm:inline text-[11px] text-gray-500">👤 {entry.teacher}</span>
        </div>
      </div>
      {canEdit && (
        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" onClick={e => e.stopPropagation()}>
          <button onClick={onDelete} className="px-2 py-0.5 rounded text-[10px] text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 transition-colors">
            REMOVE ✕
          </button>
        </div>
      )}
    </div>
  )
}