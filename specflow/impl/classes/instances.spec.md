---
id: classes.instances
status: implemented
depends_on: [classes.create]
serves: [P-CLASSES-1]
governed_by: []
---

# classes.instances


### Intent
Lesson instances are the actual scheduled occurrences of a class. For recurring lessons, instances are materialized lazily (on-demand).

### Entities
- **LessonInstance** (`lesson_instances`): lesson_id, original_lesson_occurence_date, start_datetime, end_datetime, overwrite_title (NULL inherits, `classes.edit` rule 4), level_id, notifications_enabled, status (scheduled|canceled|rescheduled|completed), notes, max_players (+ max_players_override, held, PAD-275), overridden_fields (JSON text, derived on read after PAD-275) — **unique** on (lesson_id, original_lesson_occurence_date) — `uq_lesson_instance_occurrence`, the occurrence key every materialisation lookup takes (PAD-303 closes B-046; it supersedes PAD-263's plain index) — and indexed on start_datetime

### Rules
1. **Lazy materialization**: Instances for recurring lessons are NOT pre-created. They are created on-demand when:
   - A reminder job fires for that date (until PAD-944 wave 2b retired the lesson-date jobs; a new-engine
     coach's occurrences are materialised by the engine's tick, `notifications.config` rule 18)
   - A coach manually opens that date on the calendar
   - `get_or_materialize_instance(lesson, date)` is called
   - A student acts on the occurrence: a join request (`classes.join-requests` rule 2) or a
     cancellation / proactive decline sent as `(model, originalId, date)` (`attendance.confirm`
     rule 18, PAD-288/PAD-282). Both authorise the student before creating anything
2. On materialization:
   - Instance created from lesson template (`data_for_instance()`)
   - Presences created (invited=True, confirmed=False, enrolment_source=roster) for all enrolled players through `enrol()` — the presence row IS the per-occurrence enrolment (`classes.instance-enrollment` rule 1, PAD-259)
   - Scheduler jobs set up for reminders and invitation batches (retired by PAD-944 wave 2b: none is set up)
   - Standing waiting list entries synced
3. Materialization is idempotent (safe to call multiple times)
4. Status transitions: scheduled → completed, scheduled → canceled, scheduled → rescheduled
5. **Not every step of rule 2 is essential.** Creating the instance row, its presences, and its
   scheduler jobs are essential — if one fails, materialization fails. Syncing standing waiting
   list entries is **best-effort**: it runs inside a SAVEPOINT and any failure in it must be
   contained, leaving the already-committed instance usable by the caller. A coach notifying a
   class must never see their request fail because a waiting-list side effect broke. Containment
   is never silent — every contained failure is logged at ERROR with its traceback, because
   reaching it means a callee misbehaved and that must stay diagnosable.
6. **The containment must not itself be able to raise.** Two shapes are guarded:
   - The savepoint is opened **before** the `try` that guards it, never inside it. An `except`
     branch that references a savepoint which was never opened raises `UnboundLocalError` and
     masks the original error.
   - The rollback is itself guarded. If the guarded block committed before failing, it ended the
     caller's transaction, and `savepoint.rollback()` raises the same "transaction is closed"
     error — which would escape as an HTTP 500, the exact failure the guard exists to prevent.
7. **Dead-session recovery.** When the guarded block has closed the transaction, containment is:
   log at ERROR with the traceback (this state means a callee violated the no-commit contract
   documented on `_sync_standing_entries_for_new_instance`, and must be diagnosable), call
   `db.session.rollback()` to restore a usable session for the rest of the request, and return the
   materialized instance — it was committed before the guarded block ran and is therefore valid.
   Waiting list rows staged inside the savepoint may or may not have persisted; rule 3's
   idempotency means a later materialization call reconciles them.
8. **Materialisation is serialised per series (PAD-261).** `get_or_materialize_instance` looks the
   occurrence up; a found occurrence takes no lock. A missing one locks the parent lesson row and is
   looked up again before it is created, so two concurrent callers (the scheduler and a request, say)
   produce one instance and the second finds the first. The lock ends at the next commit, and a
   caller that finds the instance under the lock commits at once, so a lookup never holds it. Since
   PAD-303 the database enforces the occurrence key too (rule 9), so the lock is what keeps the
   second caller from *failing* rather than from duplicating.
9. **One instance per occurrence, enforced by the database (PAD-303, B-046; rule number
   unconfirmed).** `lesson_instances` has a unique index `uq_lesson_instance_occurrence` on
   `(lesson_id, original_lesson_occurence_date)`. Rows whose `original_lesson_occurence_date` is
   NULL (legacy, before the column existed) are not covered — NULLs never collide — and the
   migration logs how many of them share a lesson and a calendar day so they can be backfilled
   separately. The migration that adds the index is guarded and idempotent, and it **refuses**
   (raises, naming the offending `(lesson_id, date)` groups and ids) when any duplicate group
   exists — it never silently skips, unlike PAD-273's uniques — because Session E's read-only scan
   of the staging copy of prod found zero groups on 2026-09-11 and a non-zero count later means
   new duplicates that need the B-046 merge first. Its downgrade drops the unique index and
   restores PAD-263's plain index.

### Acceptance Criteria

#### CLASSES-INSTANCES-1: Lazy materialization
- **Given** a recurring lesson on Mondays at 10:00 with players Alice and Bob
- **When** the reminder job fires for April 20
- **Then** a LessonInstance is created for April 20 10:00-11:00
- **And** two Presence records are created (one for Alice, one for Bob) with invited=True

#### CLASSES-INSTANCES-2: Instance status update
- **Given** a lesson instance with id 10 in status `scheduled`
- **When** coach POSTs to `/api/app/lesson_instance/10/status` with `{"status": "completed"}`
- **Then** the instance status changes to `completed`

#### CLASSES-INSTANCES-3: A failing standing-waiting-list sync does not fail materialization
- **Given** a recurring lesson with an enrolled player, whose coach has an active standing waiting
  list entry, and whose occurrence for that date has never been materialized
- **When** the coach POSTs `/api/app/notify/send_reminders` for that occurrence and the standing
  entry sync raises a plain exception
- **Then** the request returns 200, the LessonInstance for that date exists, and the reminder is
  actually delivered to the enrolled player

#### CLASSES-INSTANCES-4: A sync failure that closes the transaction is contained, not surfaced
- **Given** the same setup
- **When** the standing entry sync commits and *then* raises, closing the caller's transaction
- **Then** the request still returns 200 and the reminder is still actually delivered — not a 500
  `ResourceClosedError`
- **And** the failure is logged at ERROR level with its traceback

#### CLASSES-INSTANCES-5: A savepoint that cannot be opened surfaces its own cause
- **Given** the same setup
- **When** opening the SAVEPOINT itself raises
- **Then** the error surfaced is that failure, never an `UnboundLocalError` from the guard

#### CLASSES-INSTANCES-6: Two callers materialise the same occurrence at once (PAD-261, Postgres)
- **Given** a recurring occurrence that has never been materialised
- **When** two callers ask for it at the same moment
- **Then** exactly one instance exists for that date and both get it

#### CLASSES-INSTANCES-7: The occurrence key is unique in the database (PAD-303)
- **Given** a materialised instance for lesson 1 on 2026-09-10
- **When** a second row for lesson 1 on 2026-09-10 is inserted
- **Then** the database refuses it (unique `uq_lesson_instance_occurrence`)
- **And** two rows for lesson 1 with a NULL occurrence date are both accepted (not covered)

#### CLASSES-INSTANCES-8: The constraint migration refuses on duplicates and applies cleanly otherwise (PAD-303, Postgres)
- **Given** a database at the parent revision holding two instances for lesson 1 on 2026-09-10
- **When** the migration upgrades
- **Then** it raises, naming lesson 1, 2026-09-10 and both ids, and creates nothing
- **When** the duplicate is deleted and the migration upgrades again
- **Then** `uq_lesson_instance_occurrence` exists and `ix_lesson_instances_lesson_id_occurrence_date` is gone
- **And** a second upgrade changes nothing, a downgrade restores the plain index and removes the unique one, and an upgrade after that recreates it

#### CLASSES-INSTANCES-9: Materialising an occurrence places standing waiting-list students on its list (rule 2)
- **Given** a weekly class never materialised, and a student with an active standing waiting-list place with its coach
- **When** an occurrence is materialised, on demand or by sending its reminders
- **Then** the occurrence exists and the student has an active entry on its waiting list
- **And** the caller's transaction is still open and commits afterwards
test: `backend/padel_app/tests/test_pad117_savepoint_containment.py` › `test_healthy_sync_still_materializes_and_fans_out` (+1 more)

#### CLASSES-INSTANCES-10: A moved occurrence is still the same occurrence (rules 3, 9)
- **Given** an occurrence of a weekly class that a single edit moved to another time
- **When** that date is materialised again
- **Then** the same occurrence is answered, no second one is created, and a student's answer on it is kept
test: `backend/padel_app/tests/test_pad85_duplicate_materialization.py` › `test_time_diverged_occurrence_is_not_re_materialized` (+1 more)
