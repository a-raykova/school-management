'use client'

import Groups from '@/components/groups/Groups'
import { useAppData } from '@/providers/AppDataProvider'
import RoleGuard from '@/components/layout/RoleGuard'

export default function GroupsPage() {
  const { groups, teachersList, handleAddGroup, handleUpdateGroup, handleDeleteGroup } = useAppData()

  return (
    <RoleGuard allow="admin">
      <Groups
        groups={groups}
        teachers={teachersList}
        onAddGroup={handleAddGroup}
        onUpdateGroup={handleUpdateGroup}
        onDeleteGroup={handleDeleteGroup}
      />
    </RoleGuard>
  )
}
