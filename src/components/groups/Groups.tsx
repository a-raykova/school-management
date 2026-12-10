'use client'

import { useState } from 'react'
import type { Group, GroupChange, GroupSubstitution, ScheduleEntry, TeacherOption } from '@/types'
import type { DbRoom, GroupInput, GroupUpdate, SubstitutionInput } from '@/lib/api-client'
import { fetchGroupHistory } from '@/lib/api-client'
import Card, { CardHeader } from '@/components/layout/Card'
import Modal, { ModalFooter } from '@/components/layout/Modal'
import { StatusBadge } from '@/components/manage/StatusBadge'
import { RowActions } from '@/components/manage/RowActions'
import { FormError } from '@/components/manage/FormError'
import { inputCls, labelCls } from '@/constants'
import { roomFitsGroup } from '@/lib/capacity'
import { formatHistoryDate } from '@/utils/history'
import { toISO } from '@/utils/date'

const blankForm = { name: '', teacherId: '', studentCount: '' }
const blankSubForm = { substituteId: '', startDate: '', endDate: '', note: '' }

/** "16 Nov" or "16 – 20 Nov" style label for a substitution */
function formatSubRange(sub: GroupSubstitution): string {
  const fmt = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number)
    return new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
  }
  return sub.startDate === sub.endDate ? fmt(sub.startDate) : `${fmt(sub.startDate)} – ${fmt(sub.endDate)}`
}

const FIELD_LABELS: Record<string, string> = {
  name: 'Name',
  teacher: 'Teacher',
  studentCount: 'Children',
  substitute: 'Substitute',
  classesMoved: 'Existing classes moved',
}

const ACTION_LABELS: Record<GroupChange['action'], string> = {
  created: 'Created',
  updated: 'Edited',
  archived: 'Archived',
  restored: 'Restored',
}

interface GroupsProps {
  groups: Group[]
  teachers: TeacherOption[]
  schedule: ScheduleEntry[]
  rooms: DbRoom[]
  onAddGroup: (input: GroupInput) => Promise<void>
  onUpdateGroup: (id: number, changes: GroupUpdate) => Promise<void>
  onDeleteGroup: (id: number) => Promise<void>
  onAddSubstitution: (groupId: number, input: SubstitutionInput) => Promise<void>
  onRemoveSubstitution: (groupId: number, substitutionId: number) => Promise<void>
}

export default function Groups({
  groups,
  teachers,
  schedule,
  rooms,
  onAddGroup,
  onUpdateGroup,
  onDeleteGroup,
  onAddSubstitution,
  onRemoveSubstitution,
}: GroupsProps) {
  const todayISO = toISO(new Date())

  // --- add / edit ---
  const [modalOpen, setModalOpen] = useState(false)
  const [editGroup, setEditGroup] = useState<Group | null>(null)
  const [form, setForm] = useState(blankForm)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  // permanent teacher change: also hand over existing classes, from this date
  const [moveClasses, setMoveClasses] = useState(true)
  const [moveFrom, setMoveFrom] = useState('')

  // --- substitutions ---
  const [subGroup, setSubGroup] = useState<Group | null>(null)
  const [subForm, setSubForm] = useState(blankSubForm)
  const [subSaving, setSubSaving] = useState(false)
  const [subError, setSubError] = useState<string | null>(null)

  // --- history ---
  const [historyGroup, setHistoryGroup] = useState<Group | null>(null)
  const [history, setHistory] = useState<GroupChange[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)

  // classes that still run (a class handed over to a new teacher keeps an ended copy for the past)
  const groupClasses = (groupId: number) =>
    schedule.filter(e => e.groupId === groupId && !(e.endDate && e.endDate < todayISO))
  // every class ever, ended ones included — these block deleting the group
  const allGroupClasses = (groupId: number) => schedule.filter(e => e.groupId === groupId)

  // classes of this group sitting in a room that is now too small
  // (happens when the group grows or a room's capacity is lowered later)
  const overCapacityCount = (group: Group) =>
    groupClasses(group.id).filter(e => {
      const room = rooms.find(r => r.name === e.room)
      return room ? !roomFitsGroup(room.capacity, group.studentCount) : false
    }).length

  const openAdd = () => {
    setEditGroup(null)
    const firstActiveTeacher = teachers.find(t => t.isActive)
    setForm({ ...blankForm, teacherId: firstActiveTeacher ? String(firstActiveTeacher.id) : '' })
    setFormError(null)
    setModalOpen(true)
  }

  const openEdit = (group: Group) => {
    setEditGroup(group)
    setForm({
      name: group.name,
      teacherId: String(group.teacherId),
      studentCount: String(group.studentCount),
    })
    setFormError(null)
    setMoveClasses(true)
    setMoveFrom(todayISO)
    setModalOpen(true)
  }

  const closeModal = () => { setModalOpen(false); setEditGroup(null) }

  const handleSave = async () => {
    const name = form.name.trim()
    const teacherId = Number(form.teacherId)
    const studentCount = Number(form.studentCount)

    if (!name) { setFormError('Group name is required'); return }
    if (!teacherId) { setFormError('Please choose a teacher'); return }
    if (!Number.isInteger(studentCount) || studentCount < 1) {
      setFormError('Number of children must be a whole number of at least 1')
      return
    }

    setSaving(true)
    try {
      if (editGroup) {
        const changes: GroupUpdate = { name, teacherId, studentCount }
        if (teacherChanging && editGroupClassCount > 0 && moveClasses) {
          if (!moveFrom) { setFormError('Please choose from which date the classes move'); return }
          changes.moveClassesFrom = moveFrom
        }
        await onUpdateGroup(editGroup.id, changes)
      } else {
        await onAddGroup({ name, teacherId, studentCount })
      }
      closeModal()
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Failed to save group')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (group: Group) => {
    const count = allGroupClasses(group.id).length
    const warning = count > 0
      ? `"${group.name}" is used by ${count} class${count === 1 ? '' : 'es'}. It can't be deleted, so it'll be archived instead — it'll disappear from new bookings but existing classes keep working. Continue?`
      : `Delete "${group.name}"? Its edit history will be deleted too. This can't be undone.`
    if (!confirm(warning)) return
    await onDeleteGroup(group.id)
  }

  const handleRestore = (group: Group) =>
    onUpdateGroup(group.id, { isActive: true })
      .catch(e => alert(e instanceof Error ? e.message : 'Failed to restore group'))

  const openHistory = async (group: Group) => {
    setHistoryGroup(group)
    setHistory([])
    setHistoryError(null)
    setHistoryLoading(true)
    try {
      setHistory(await fetchGroupHistory(group.id))
    } catch (e) {
      setHistoryError(e instanceof Error ? e.message : 'Failed to load history')
    } finally {
      setHistoryLoading(false)
    }
  }

  // --- substitutions ---
  // the group object in state is the fresh one (it's replaced after every change)
  const currentSubGroup = subGroup ? groups.find(g => g.id === subGroup.id) ?? subGroup : null

  const openSubstitutions = (group: Group) => {
    setSubGroup(group)
    setSubForm({ ...blankSubForm, startDate: todayISO, endDate: todayISO })
    setSubError(null)
  }

  const handleAddSubstitution = async () => {
    if (!currentSubGroup) return
    const substituteId = Number(subForm.substituteId)
    if (!substituteId) { setSubError('Please choose a substitute teacher'); return }
    if (!subForm.startDate || !subForm.endDate) { setSubError('Please choose the dates'); return }
    if (subForm.endDate < subForm.startDate) { setSubError('The end date cannot be before the start date'); return }

    setSubSaving(true)
    try {
      await onAddSubstitution(currentSubGroup.id, {
        substituteId,
        startDate: subForm.startDate,
        endDate: subForm.endDate,
        note: subForm.note.trim() || null,
      })
      setSubForm({ ...blankSubForm, startDate: todayISO, endDate: todayISO })
      setSubError(null)
    } catch (e) {
      setSubError(e instanceof Error ? e.message : 'Failed to add substitute')
    } finally {
      setSubSaving(false)
    }
  }

  const handleRemoveSubstitution = async (sub: GroupSubstitution) => {
    if (!currentSubGroup) return
    const started = sub.startDate < todayISO
    const question = started
      ? `End ${sub.substituteName}'s substitution now? Days they already taught stay theirs; from today ${currentSubGroup.teacherName} teaches again.`
      : `Cancel ${sub.substituteName}'s substitution (${formatSubRange(sub)})?`
    if (!confirm(question)) return
    try {
      await onRemoveSubstitution(currentSubGroup.id, sub.id)
    } catch (e) {
      setSubError(e instanceof Error ? e.message : 'Failed to remove substitute')
    }
  }

  // teacher change on a group doesn't move its existing classes by default — tell the admin
  const teacherChanging =
    editGroup !== null && form.teacherId !== '' && Number(form.teacherId) !== editGroup.teacherId
  const editGroupClassCount = editGroup ? groupClasses(editGroup.id).length : 0

  return (
    <div>
      <h1 className="text-[18px] font-medium text-gray-900 mb-4">Groups</h1>

      <Card>
        <CardHeader
          title="Groups"
          action={
            <button
              onClick={openAdd}
              className="px-3.5 py-1.5 bg-blue-50 text-blue-700 rounded-lg text-[12px] font-medium hover:bg-blue-100 transition-colors"
            >
              + Add group
            </button>
          }
        />
        {groups.length === 0 ? (
          <p className="text-[12px] text-gray-400 italic">No groups yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead>
                <tr className="text-left text-[11px] text-gray-400 uppercase tracking-wider">
                  <th className="pb-2 font-medium">Group</th>
                  <th className="pb-2 font-medium">Teacher</th>
                  <th className="pb-2 font-medium">Children</th>
                  <th className="pb-2 font-medium">Classes</th>
                  <th className="pb-2 font-medium">Status</th>
                  <th className="pb-2 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {groups.map(group => {
                  const count = groupClasses(group.id).length
                  const overCap = overCapacityCount(group)
                  return (
                    <tr key={group.id} className={!group.isActive ? 'opacity-50' : ''}>
                      <td className="py-2.5">
                        <div className="font-medium text-gray-800">{group.name}</div>
                        {group.substitutions.map(sub => (
                          <div key={sub.id} className="text-[11px] text-blue-700">
                            🔁 {sub.startDate <= todayISO ? 'Substitute' : 'Upcoming substitute'}: {sub.substituteName} · {formatSubRange(sub)}
                          </div>
                        ))}
                        {overCap > 0 && (
                          <div className="text-[11px] text-amber-700">
                            ⚠ {overCap} class{overCap === 1 ? '' : 'es'} in a room that is too small
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 text-gray-600">{group.teacherName}</td>
                      <td className="py-2.5 text-gray-600">{group.studentCount}</td>
                      <td className="py-2.5 text-gray-600">{count}</td>
                      <td className="py-2.5">
                        <StatusBadge active={group.isActive} />
                      </td>
                      <td className="py-2.5">
                        <div className="flex justify-end gap-1.5">
                        {group.isActive && (
                          <button
                            onClick={() => openSubstitutions(group)}
                            className="px-2.5 py-1 rounded text-[11px] text-blue-700 bg-blue-50 hover:bg-blue-100 transition-colors"
                          >
                            Substitute
                          </button>
                        )}
                        <RowActions
                          isActive={group.isActive}
                          onEdit={() => openEdit(group)}
                          onHistory={() => openHistory(group)}
                          onDeleteOrRestore={() => group.isActive ? handleDelete(group) : handleRestore(group)}
                        />
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Add / edit modal */}
      <Modal isOpen={modalOpen} onClose={closeModal} title={editGroup ? 'Edit group' : 'Add group'}>
        <div className="space-y-3">
          <div>
            <label className={labelCls}>Group name</label>
            <input
              type="text"
              value={form.name}
              onChange={e => { setForm({ ...form, name: e.target.value }); setFormError(null) }}
              placeholder="e.g. English B2 – Kids"
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Teacher</label>
            <select
              value={form.teacherId}
              onChange={e => { setForm({ ...form, teacherId: e.target.value }); setFormError(null) }}
              className={inputCls}
            >
              <option value="" disabled>Choose a teacher</option>
              {teachers
                .filter(t => t.isActive || t.id === editGroup?.teacherId)
                .map(t => (
                  <option key={t.id} value={t.id}>
                    {t.name}{!t.isActive ? ' (archived)' : ''}
                  </option>
                ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Number of children</label>
            <input
              type="number"
              min={1}
              step={1}
              value={form.studentCount}
              onChange={e => { setForm({ ...form, studentCount: e.target.value }); setFormError(null) }}
              placeholder="e.g. 8"
              className={inputCls}
            />
          </div>
          {teacherChanging && editGroupClassCount > 0 && (
            <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 space-y-2">
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={moveClasses}
                  onChange={e => setMoveClasses(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  Also move this group&apos;s {editGroupClassCount} existing class{editGroupClassCount === 1 ? '' : 'es'} to
                  the new teacher
                </span>
              </label>
              {moveClasses ? (
                <div className="pl-5 space-y-1">
                  <div className="flex items-center gap-2">
                    <span>from</span>
                    <input
                      type="date"
                      value={moveFrom}
                      onChange={e => setMoveFrom(e.target.value)}
                      className="border border-amber-200 rounded px-2 py-0.5 bg-white text-gray-800"
                    />
                  </div>
                  <p className="text-amber-700">
                    Classes before that date stay with the current teacher, so worked hours and honorariums don&apos;t change.
                  </p>
                </div>
              ) : (
                <p className="pl-5 text-amber-700">
                  Existing classes keep their current teacher. Only new classes will use the new teacher.
                </p>
              )}
              <p className="text-amber-700">
                Only for a few days (e.g. the teacher is sick)? Use <span className="font-medium">Substitute</span> instead.
              </p>
            </div>
          )}
        </div>
        {formError && <FormError message={formError} />}
        <ModalFooter
          onCancel={closeModal}
          onConfirm={handleSave}
          confirmLabel={saving ? 'Saving…' : (editGroup ? 'Save changes' : 'Add group')}
        />
      </Modal>

      {/* History modal */}
      <Modal
        isOpen={historyGroup !== null}
        onClose={() => setHistoryGroup(null)}
        title={historyGroup ? `History – ${historyGroup.name}` : ''}
      >
        {historyLoading ? (
          <p className="text-[12px] text-gray-400">Loading…</p>
        ) : historyError ? (
          <FormError message={historyError} />
        ) : history.length === 0 ? (
          <p className="text-[12px] text-gray-400 italic">No history yet.</p>
        ) : (
          <ul className="max-h-[50vh] overflow-y-auto divide-y divide-gray-100">
            {history.map(h => (
              <li key={h.id} className="py-2">
                <div className="text-[12.5px] font-medium text-gray-800">{ACTION_LABELS[h.action]}</div>
                {Object.entries(h.changes).map(([field, { from, to }]) => (
                  <div key={field} className="text-[12px] text-gray-600">
                    {FIELD_LABELS[field] ?? field}:{' '}
                    {h.action === 'created' ? (
                      <span className="font-medium">{to}</span>
                    ) : (
                      <>
                        <span className="line-through text-gray-400">{from ?? '—'}</span> →{' '}
                        <span className="font-medium">{to ?? '—'}</span>
                      </>
                    )}
                  </div>
                ))}
                <div className="text-[11px] text-gray-400 mt-0.5">
                  {formatHistoryDate(h.createdAt)} · {h.changedBy ?? 'unknown user'}
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end mt-3.5">
          <button
            onClick={() => setHistoryGroup(null)}
            className="px-3.5 py-1.5 border border-gray-200 rounded-lg text-[12px] text-gray-700 hover:bg-gray-50 transition-colors"
          >
            Close
          </button>
        </div>
      </Modal>

      {/* Substitutions modal */}
      <Modal
        isOpen={currentSubGroup !== null}
        onClose={() => setSubGroup(null)}
        title={currentSubGroup ? `Substitute – ${currentSubGroup.name}` : ''}
      >
        {currentSubGroup && (
          <div className="space-y-4">
            <p className="text-[12px] text-gray-500">
              Regular teacher: <span className="font-medium text-gray-700">{currentSubGroup.teacherName}</span>.
              During a substitution every class of this group is taught by the substitute: it shows in their schedule
              and counts in their worked hours. Afterwards the regular teacher is back automatically.
            </p>

            {/* current + upcoming */}
            <div>
              <div className={labelCls}>Current and upcoming</div>
              {currentSubGroup.substitutions.length === 0 ? (
                <p className="text-[12px] text-gray-400 italic">No substitutions.</p>
              ) : (
                <ul className="divide-y divide-gray-100">
                  {currentSubGroup.substitutions.map(sub => {
                    const started = sub.startDate < todayISO
                    return (
                      <li key={sub.id} className="py-2 flex items-center justify-between gap-2">
                        <div>
                          <div className="text-[12.5px] font-medium text-gray-800">
                            {sub.substituteName} · {formatSubRange(sub)}
                          </div>
                          {sub.note && <div className="text-[11px] text-gray-500">{sub.note}</div>}
                        </div>
                        <button
                          onClick={() => handleRemoveSubstitution(sub)}
                          className="px-2.5 py-1 rounded text-[11px] text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 transition-colors shrink-0"
                        >
                          {started ? 'End now' : 'Cancel'}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>

            {/* add */}
            <div className="space-y-3 border-t border-gray-100 pt-3">
              <div className={labelCls}>Add substitute</div>
              <div>
                <label className={labelCls}>Substitute teacher</label>
                <select
                  value={subForm.substituteId}
                  onChange={e => { setSubForm({ ...subForm, substituteId: e.target.value }); setSubError(null) }}
                  className={inputCls}
                >
                  <option value="" disabled>Choose a teacher</option>
                  {teachers
                    .filter(t => t.isActive && t.id !== currentSubGroup.teacherId)
                    .map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className={labelCls}>From</label>
                  <input
                    type="date"
                    value={subForm.startDate}
                    onChange={e => {
                      const startDate = e.target.value
                      // keep the range valid when the start moves past the end
                      const endDate = subForm.endDate && subForm.endDate < startDate ? startDate : subForm.endDate
                      setSubForm({ ...subForm, startDate, endDate })
                      setSubError(null)
                    }}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>To (including)</label>
                  <input
                    type="date"
                    value={subForm.endDate}
                    min={subForm.startDate || undefined}
                    onChange={e => { setSubForm({ ...subForm, endDate: e.target.value }); setSubError(null) }}
                    className={inputCls}
                  />
                </div>
              </div>
              <div>
                <label className={labelCls}>Note (optional)</label>
                <input
                  type="text"
                  value={subForm.note}
                  onChange={e => setSubForm({ ...subForm, note: e.target.value })}
                  placeholder="e.g. sick leave"
                  className={inputCls}
                />
              </div>
              {subError && <FormError message={subError} />}
              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setSubGroup(null)}
                  className="px-3.5 py-1.5 border border-gray-200 rounded-lg text-[12px] text-gray-700 hover:bg-gray-50 transition-colors"
                >
                  Close
                </button>
                <button
                  onClick={handleAddSubstitution}
                  disabled={subSaving}
                  className="px-3.5 py-1.5 bg-blue-600 text-white rounded-lg text-[12px] font-medium hover:bg-blue-500 transition-colors disabled:opacity-50"
                >
                  {subSaving ? 'Saving…' : 'Add substitute'}
                </button>
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
