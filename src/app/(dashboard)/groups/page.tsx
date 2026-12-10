'use client'

import Groups from '@/components/groups/Groups'
import { useAppData } from '@/providers/AppDataProvider'
import RoleGuard from '@/components/layout/RoleGuard'

export default function GroupsPage() {
  const {
    groups,
    teachersList,
    schedule,
    dbRooms,
    handleAddGroup,
    handleUpdateGroup,
    handleDeleteGroup,
    handleAddSubstitution,
    handleRemoveSubstitution,
  } = useAppData()

  return (
    <RoleGuard allow="admin">
      <Groups
        groups={groups}
        teachers={teachersList}
        schedule={schedule}
        rooms={dbRooms}
        onAddGroup={handleAddGroup}
        onUpdateGroup={handleUpdateGroup}
        onDeleteGroup={handleDeleteGroup}
        onAddSubstitution={handleAddSubstitution}
        onRemoveSubstitution={handleRemoveSubstitution}
      />
    </RoleGuard>
  )
}
