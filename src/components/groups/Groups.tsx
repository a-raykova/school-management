'use client'

import { useState } from 'react'
import type { Group, GroupChange, ScheduleEntry, TeacherOption } from '@/types'
import type { DbRoom, GroupInput, GroupUpdate } from '@/lib/api-client'
import { fetchGroupHistory } from '@/lib/api-client'
import Card, { CardHeader } from '@/components/layout/Card'
import Modal, { ModalFooter } from '@/components/layout/Modal'
import { StatusBadge } from '@/components/manage/StatusBadge'
import { RowActions } from '@/components/manage/RowActions'
import { FormError } from '@/components/manage/FormError'
import { inputCls, labelCls } from '@/constants'
import { formatHistoryDate } from '@/utils/history'
import { roomFitsGroup } from '@/lib/capacity'
import { toISO } from '@/utils/date'

const blankForm = { name: '', teacherId: '', studentCount: '' }

// how each changed field is shown in the history modal
const FIELD_LABELS: Record<string, string> = {
  name: 'Name',
  teacher: 'Teacher',
  studentCount: 'Children',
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
}

export default function Groups({
  groups,
  teachers,
  schedule,
  rooms,
  onAddGroup,
  onUpdateGroup,
  onDeleteGroup,
}: GroupsProps) {
  // --- add / edit ---
  const [modalOpen, setModalOpen] = useState(false)
  const [editGroup, setEditGroup] = useState<Group | null>(null)
  const [form, setForm] = useState(blankForm)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  // --- history ---
  const [historyGroup, setHistoryGroup] = useState<Group | null>(null)
  const [history, setHistory] = useState<GroupChange[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)

  const todayISO = toISO(new Date())

  // classes that still run (an ended class only keeps its past dates)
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
        await onUpdateGroup(editGroup.id, { name, teacherId, studentCount })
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

  // the server deletes the group if no class uses it, otherwise archives it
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
                  const overCap = overCapacityCount(group)
                  return (
                  <tr key={group.id} className={!group.isActive ? 'opacity-50' : ''}>
                    <td className="py-2.5">
                      <div className="font-medium text-gray-800">{group.name}</div>
                      {overCap > 0 && (
                        <div className="text-[11px] text-amber-700">
                          ⚠ {overCap} class{overCap === 1 ? '' : 'es'} in a room that is too small
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 text-gray-600">{group.teacherName}</td>
                    <td className="py-2.5 text-gray-600">{group.studentCount}</td>
                    <td className="py-2.5 text-gray-600">{groupClasses(group.id).length}</td>
                    <td className="py-2.5">
                      <StatusBadge active={group.isActive} />
                    </td>
                    <td className="py-2.5">
                      <RowActions
                        isActive={group.isActive}
                        onEdit={() => openEdit(group)}
                        onHistory={() => openHistory(group)}
                        onDeleteOrRestore={() => group.isActive ? handleDelete(group) : handleRestore(group)}
                      />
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
    </div>
  )
}
