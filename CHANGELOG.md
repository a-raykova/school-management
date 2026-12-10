# Changelog
## [1.7.0] – 2026-12-10
### Added
- Editing a recurring class asks "Apply changes to": only this date / this and following / all dates
  - "Only this date": that date is cancelled and a one-off class is added (same week)
  - "This and following": the class is split; earlier dates and worked hours stay unchanged
  - "All dates": rewrites the whole class (admin, or before the first lesson / room only)
- Changing a group's teacher can hand over its classes from a chosen date (past stays with the old teacher)
- The new teacher must be free at those times (clash check)
- Substitute teachers for a group for a date range: shown in Schedule (🔁), Dashboard and Week,
  worked hours go to the substitute; clash check; both teachers get an announcement

## [1.6.0] – 2026-12-08
### Added
- Classes are created per group: the group sets the teacher and the subject
- Add the same class on several days at once (all or nothing)
- Room list in "Add class" only shows rooms big enough for the group
- Teacher clash check: a teacher can't have two classes at the same time
- Groups page: "Classes" column and a warning for classes in a room that is too small
### Changed
- Deleting a class that already took place ends it (past dates and worked hours stay)
- Class duration is calculated on the server from start/end times
- Teacher rules enforced on the server: no classes in the past, 5-minute lock,
  no timing changes or deletion of classes that took place, no overtime marking
- Server uses the school's time zone (SCHOOL_TIMEZONE, default Europe/Sofia)

## [1.5.0] – 2026-11-29
### Added
- Groups page (admin only): create, edit, archive/delete groups (name, teacher, number of children)
- Group edit history (who, when, from → to), opened with the "History" button
- GET /api/groups: admins get all groups, teachers only their own (for "Add class" later)
### Fixed
- Deleting a teacher who leads a group archives them instead of failing

## [1.4.0] – 2026-11-23
### Added
- Room capacity (max children) in Manage → Rooms: field in the room form, new "Capacity" column
- Capacity history per room (who, when, from → to), opened with the new "History" button
### Fixed
- A failed room restore now shows an error instead of failing silently

## [1.3.0] – 2026-11-17
### Added (database)
- Room capacity column and RoomCapacityChange history table
- Group, GroupChange (history) and GroupSubstitution tables
- ScheduleEntry.groupId and ScheduleEntry.endDate columns
- No existing data changed

## [1.2.0] – 2026-11-17
### Security
- Security headers on every response (clickjacking, nosniff, referrer, HSTS); X-Powered-By removed
- Unexpected API errors return a general message; details only in the server log
- Teachers no longer receive other teachers' emails and pay rates; emails saved in lowercase
- Google Forms webhook: constant-time secret check, max field length 200

## [1.1.0] – 2026-11-17
### Changed
- Upgraded to Next 16 and React 19
- middleware.ts renamed to proxy.ts (Next 16 requirement)
- Dynamic API routes await `params` (Next 16 requirement)
- ESLint 9 with flat config (eslint.config.mjs)
- Prisma 7.10.1

## [1.0.0] – 2026-11-17
- Starting point before any steps towards upgrade