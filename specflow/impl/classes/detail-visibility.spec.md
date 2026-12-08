---
id: classes.detail-visibility
status: implemented
depends_on: [classes.instances, attendance.presence, notifications.reminders]
serves: [P-CLASSES-4]
governed_by: []
---

# classes.detail-visibility


### Intent
The class detail payload is role-scoped. A coach sees the full class (all participants,
everyone's attendance/absence records, and the open-spot notification/invitation log). A
student (player) sees only their own participation — never other students' data. This prevents
a student who joins a class (e.g. by accepting an open-spot notification) from viewing
coach-only information about other players.

### Rules
1. The class detail endpoint (`POST /api/app/class_instance`) is authenticated (`@jwt_required()`)
   and filters its payload based on the requesting user's role.
2. **Coach view** (requesting user is a coach): full payload — complete `participants` list, all
   `presences`, and the full `invitations` (notification) log. Unchanged from prior behavior.
3. **Student view** (requesting user is a player, not a coach): the payload includes the class's
   shared, non-sensitive fields (name, coach id, level, date/time, status, notes, planned
   exercises, and **(PO M-7512)** its filled-spots count `participantCount`: one number, no names or
   ids, the same value the calendar event carries to that student) plus ONLY the student's own data:
   - `participants` MUST NOT contain other students. It is empty, or contains only the requesting
     student's own player entry.
   - `presences` MUST contain only the requesting student's own presence row (their status /
     justified-or-unjustified absence). Other students' presence and absence records are omitted.
   - `invitations` MUST contain only notification events addressed to the requesting student (or be
     empty). Who else received open-spot notifications is never exposed to a student.
4. Any endpoint returning per-instance presence data (`GET /api/app/lesson_instance/<id>` and
   `GET /api/app/lesson_instance/<id>/presences`) is authenticated and applies the same
   student-scoping: a student receives only their own presence row.

5. **Reads are scoped to the class's own people (PAD-257, audit H1).** Before any of the three
   id-keyed reads (`POST /api/app/class_instance`, `GET /api/app/lesson_instance/<id>`,
   `GET /api/app/lesson_instance/<id>/presences`) returns anything, the caller must be:
   - a **coach who owns the class** (`coach_owns_lesson` / `coach_owns_instance`, the PAD-92
     helpers) **or a coach who is a member of the class's club** (`Association_CoachClub` on
     `lessons.club_id`) — colleagues cover for each other; a coach from another club gets 403; or
   - a **student enrolled in it** — an `Association_PlayerLessonInstance` or `Presence` row for
     the instance, or an `Association_PlayerLesson` row for the parent lesson; or
   - a **rostered student who may ask for an open spot in it** — the one exception,
     `classes.join-requests` rule 16: they hold a join request for that instance, or it is
     advertised, open, not full and they pass its bar. They get the student view (rule 3).
     **(PAD-352)** The exception applies only to a request that declares the `open-spots`
     capability (`eligibility.open-spot-visibility` rule 12). An undeclared client, meaning the
     App Store builds that predate open spots, is treated like any other student who isn't
     enrolled: 403. Those builds never show such a class, so this only closes the by-id path.
   Any other student gets 403.
   The role check alone (rules 2–4) never suffices: an id-keyed read by a coach of another club
   used to return every participant with email and phone. 404 for an unknown id still comes
   before 403 for a known one, matching the PAD-92 write guards.

6. **The class type shows beside the title (PAD-925).** The class detail, for the coach and the
   student alike, shows a chip beside the class name: "Particular" for a private class,
   "Academia" for an academy one (`classType` on the calendar event and the class payload). A class
   with no known type shows no chip. Both shells read the key from one shared helper.

7. **The class payload carries the occurrence's capacity (PAD-941).** `POST /api/app/class_instance`
   returns `maxPlayers`: the capacity of that occurrence (its own override, else the series'; for a
   date not materialised yet, the series'), the same number the calendar event carries, for the
   coach and the student alike. The class screens read the capacity from this payload, never from
   the route or the calendar card that opened them, so a capacity saved on the screen shows there
   once the save's refresh lands.

### Acceptance Criteria

#### CLASSES-DETAIL-VISIBILITY-1: A class is readable only by its own coaches, club colleagues and enrolled students (PAD-257)
- **Given** coach Ana owns a class at club Norte, coach Carla is another member of Norte, coach Bruno belongs to club Sul, student Rui is enrolled and student Sara is not
- **When** each calls `POST /class_instance`, `GET /lesson_instance/<id>` and `GET /lesson_instance/<id>/presences` for that class
- **Then** Ana and Carla get 200 with the coach payload, Rui gets 200 with only his own presence, and Bruno and Sara get 403 with no participant, email or phone in the body

#### CLASSES-DETAIL-VISIBILITY-2: An open spot opens by id only for a client that declares it (PAD-352)
- **Given** a class advertised to student Sara (visible, open, not full, and she passes its bar),
  with Sara not enrolled in it
- **When** she calls `POST /class_instance`, `GET /lesson_instance/<id>` and
  `GET /lesson_instance/<id>/presences` for it, once with `X-LevApp-Capabilities: open-spots` and
  once without the header
- **Then** she gets 200 with the student view when she declares it, and 403 when she doesn't

#### CLASSES-DETAIL-VISIBILITY-3: Coach sees the full class detail
- **Given** a coach who owns a class instance with players Alice and Bob, where Bob is absent
- **When** the coach requests the class instance detail
- **Then** the payload lists both Alice and Bob in `participants`
- **And** includes both players' `presences` (including Bob's absence + justification)
- **And** includes the full `invitations`/notification log

#### CLASSES-DETAIL-VISIBILITY-4: Student sees only their own class detail
- **Given** a student (Alice) enrolled in a class instance that also has Bob, with open-spot
  notifications sent to other players
- **When** Alice requests the same class instance detail
- **Then** the payload does NOT contain Bob (or any other student) in `participants`
- **And** `presences` contains only Alice's own record — no other student's presence/absence
- **And** `invitations` does not reveal notifications sent to other players
- **And** Alice can still see the class name, coach, date/time and her own status

#### CLASSES-DETAIL-VISIBILITY-5: An unknown class is not found before any scoping, and no session reads nothing (rules 1, 5)
- **Given** a coach of another club
- **When** they GET `/api/app/lesson_instance/999999`, an id that does not exist
- **Then** the answer is 404, not 403
- **And** `GET /api/app/lesson_instance/<id>/presences` with no token answers 401
test: `backend/padel_app/tests/test_pad257_class_read_scope.py` › `test_unknown_instance_is_404_before_any_scoping` (+1 more)

#### CLASSES-DETAIL-VISIBILITY-6: The class detail shows a Particular or Academia chip beside the title (PAD-925, rule 6)
- **Given** a private class, an academy class and a class with no known type
- **When** the coach, and then an enrolled student, open each class's detail on web and on the phone
- **Then** the private class shows "Particular", the academy class shows "Academia", and the third shows no chip
test: `frontend/apps/web/src/components/calendar/ClassDetailSheet.classType.test.tsx`, `frontend/apps/mobile/src/features/calendar/class-type-chip-render.test.ts`, `frontend/packages/config/src/class-type-chip.test.ts`

#### CLASSES-DETAIL-VISIBILITY-7: The class read carries the occurrence's own capacity (PAD-941, rule 7)
- **Given** a weekly class of 16, one date with its own capacity of 12, and one date not materialised
- **When** the coach reads each date through `POST /class_instance`
- **Then** the first answers `maxPlayers` 12 and the second 16
- **And** the iOS class screen opened from a calendar card that said 16 shows 12 once the read lands

### Notes
- Source: ticket PAD-36 (privacy leak — student sees restricted class info).

### Open questions
- **Assumption, pending the owner (PO M-7512):** "another student's participation" (promise P-CLASSES-4) means identity: who is in the class, who attended, who was invited. The filled-spots number is not that, and the calendar card already shows it to the same student (`calendar.view` rule 8). If the owner says a count is covered, `participantCount` is removed from the student payload and the sheet goes back to the student's own row; this is reverted.
