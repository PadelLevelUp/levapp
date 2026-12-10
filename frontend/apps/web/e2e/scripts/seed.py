#!/usr/bin/env python
"""
Seeds the levelup_test database with E2E test fixtures.
Run from the backend directory with test DB env vars set.
"""
import sys
import os

# Ensure the backend package is importable
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)) + "/../../../../../backend")

from padel_app import create_app
from padel_app.sql_db import db
from padel_app.models.users import User
from padel_app.models.coaches import Coach
from padel_app.models.players import Player
from padel_app.models.clubs import Club
from padel_app.models.coach_levels import CoachLevel
from padel_app.models.evaluation_category import EvaluationCategory
from padel_app.models.lessons import Lesson
from padel_app.models.lesson_instances import LessonInstance
from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
from padel_app.models.Association_CoachLessonInstance import Association_CoachLessonInstance
from padel_app.models.presences import Presence
from padel_app.models.reminder_attempts import ReminderAttempt
from padel_app.services.lesson_service import enrol
from padel_app.tools.unit_of_work import unit_of_work
from padel_app.models.Association_CoachClub import Association_CoachClub
from padel_app.models.Association_CoachLesson import Association_CoachLesson
from padel_app.models.Association_PlayerLesson import Association_PlayerLesson
from padel_app.models.notification_config import NotificationConfig
from padel_app.models.notification_event import NotificationEvent
from padel_app.models.conversations import Conversation
from padel_app.models.conversation_participants import ConversationParticipant
from padel_app.models.messages import Message
import json
from werkzeug.security import generate_password_hash
from datetime import datetime, timedelta, timezone


from seed_dates import seed_dates, seed_today  # noqa: E402  (same directory)


def _enrol(instance, player, *, invited=True, confirmed=False, status=None,
           justification=None, validated=False, late_cancellation=False):
    """PAD-259 (classes.instance-enrollment rule 4): the presence row IS the
    enrolment and only `enrol()` creates it (plus the phase-1 shadow junction
    row). The seed then sets the attendance fields the scenario needs."""
    db.session.flush()
    presence = enrol(player.id, instance, "roster", invited=invited, confirmed=confirmed, validated=validated)
    presence.status = status
    presence.justification = justification
    presence.late_cancellation = late_cancellation
    return presence


def _utcnow_naive() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


# PAD-223: every fixture date comes from one pure function so no two fixtures
# can collide on any weekday — `test_seed_dates.py` walks all seven. Pin the
# anchor with E2E_SEED_TODAY=YYYY-MM-DD to reproduce a run on another weekday.
DATES = seed_dates(seed_today())


# PAD-362: past-dated evaluation entries. The API always stamps utcnow, so an
# E2E spec cannot produce history through it. PAD-362 shipped it OFF ("the spec
# that first needs history turns it on and runs the suite with it"); PAD-375 is
# that spec (evaluation-evolution.spec.ts, Maestro 79) and turns it ON by default —
# E2E_SEED_EVALUATION_HISTORY=0 opts out. It touches only "E2E Student Two" and the
# seeded Forehand category: the evaluation specs that expect Forehand to open "not
# rated" use "E2E Student", and the category-delete spec counts scores on a category
# it creates itself. (days before DATES.today, score) — never the wall clock.
# PAD-403: values are 1-5 (stars) to match the seeded Forehand category's scale.
EVALUATION_HISTORY_POINTS = [(120, 1), (90, 2), (60, 2), (30, 3), (7, 4)]


def seed_e2e_evaluation_history(coach_player, category):
    """Five past-dated scores for one coach-player link in one category."""
    # On by default since PAD-375 ("Evolução" and its E2E need a history that spans months);
    # E2E_SEED_EVALUATION_HISTORY=0 opts out. Only "E2E Student Two" gets it, and no other spec
    # or flow reads that student's evaluations.
    if os.environ.get("E2E_SEED_EVALUATION_HISTORY", "1") == "0":
        return []
    # Imported here so the default seed never depends on the tests package.
    from padel_app.tests.evaluation_history import seed_evaluation_history

    # PAD-375: filed in records, because the record API — the history cards and "Evolução" — reads nothing else.
    return seed_evaluation_history(
        coach_player.id, category.id, EVALUATION_HISTORY_POINTS, anchor=DATES.today, in_records=True
    )

app = create_app()

with app.app_context(), unit_of_work():
    # ── Users ─────────────────────────────────────────────────────────────────
    # PAD-40: seed the active E2E users with language="en" so the app UI renders in
    # English for the existing E2E suite (whose locators match English copy). App-wide
    # i18n keeps EN strings identical to the current copy; the PT rollout is verified
    # separately in language-preference.spec.ts.
    coach_user = User(
        name="E2E Coach",
        username="e2e-coach",
        email="e2e-coach@test.com",
        password=generate_password_hash("E2eCoach123!"),
        status="active",
        language="en",
        # PAD-55: super-admin, which `/api/app/notify/process_rounds` requires
        # (proactive-decline spec). The editor deletes this once served are the
        # E2E-only cleanup routes now (PAD-550).
        is_superadmin=True,
    )
    db.session.add(coach_user)

    student_user = User(
        name="E2E Student",
        username="e2e-student",
        email="e2e-student@test.com",
        password=generate_password_hash("E2eStudent123!"),
        status="active",
        language="en",
    )
    db.session.add(student_user)

    student2_user = User(
        name="E2E Student Two",
        username="e2e-student-2",
        email="e2e-student-2@test.com",
        password=generate_password_hash("E2eStudent2123!"),
        status="active",
        language="en",
    )
    db.session.add(student2_user)

    # PAD-215: a student with NO coach and NO club — the unknown-sender case
    # (messaging.block-and-report rule 7). e2e-student / e2e-student-2 share the
    # seeded coach and club, so a message between them is always "known".
    student3_user = User(
        name="E2E Student Three",
        username="e2e-student-3",
        email="e2e-student-3@test.com",
        password=generate_password_hash("E2eStudent3123!"),
        status="active",
        language="en",
    )
    db.session.add(student3_user)

    # Inactive player (no account yet) — for invite-link tests
    ghost_user = User(
        name="Ghost Player",
        username="ghost-player",
        email=None,
        password=None,
        status="inactive",
    )
    db.session.add(ghost_user)

    # Coach with NO levels defined — for the empty-levels dropdown case (PAD-29)
    nolevels_coach_user = User(
        name="E2E Coach No Levels",
        username="e2e-coach-nolevels",
        email="e2e-coach-nolevels@test.com",
        password=generate_password_hash("E2eCoach123!"),
        status="active",
        language="en",
    )
    db.session.add(nolevels_coach_user)

    # PAD-306: an APPROVED coach with NO club — the prerequisite of the mobile
    # flow 45-club-join-request (clubs.join-request), which used to depend on an
    # account prepared by hand (MAESTRO_COACH_NOCLUB_*). Deliberately gets no
    # Association_CoachClub row below; nothing else in the suite uses it.
    noclub_coach_user = User(
        name="E2E Coach No Club",
        username="e2e-coach-noclub",
        email="e2e-coach-noclub@test.com",
        password=generate_password_hash("E2eCoach123!"),
        status="active",
        language="en",
    )
    db.session.add(noclub_coach_user)

    # PAD-532: a REJECTED coach, for mobile flow 29-coach-rejection. The staff
    # console owns approving and rejecting now, so the flow cannot reject a fresh
    # sign-up through the product API any more; it signs in as this account
    # instead (login says why, "request again" lands on the pending screen).
    # The flow mutates it (rejected -> pending), so it runs once per seeded DB.
    rejected_coach_user = User(
        name="E2E Coach Rejected",
        username="e2e-coach-rejected",
        email="e2e-coach-rejected@test.com",
        password=generate_password_hash("E2eCoach123!"),
        # A rejection disables the login (auth.coach-approval rule 10); login still says why.
        status="disabled",
        language="en",
    )
    db.session.add(rejected_coach_user)

    db.session.flush()

    # ── Coach / Player rows ────────────────────────────────────────────────────
    coach = Coach(user_id=coach_user.id)
    db.session.add(coach)

    # Coach with no levels (PAD-29) — deliberately gets no CoachLevel rows below.
    nolevels_coach = Coach(user_id=nolevels_coach_user.id)
    db.session.add(nolevels_coach)

    # PAD-306: approved, and never linked to a club (see the user above).
    noclub_coach = Coach(user_id=noclub_coach_user.id, approval_status="approved")
    db.session.add(noclub_coach)

    rejected_coach = Coach(
        user_id=rejected_coach_user.id,
        approval_status="rejected",
        rejection_reason="Maestro: not a coach",
    )
    db.session.add(rejected_coach)

    student = Player(user_id=student_user.id)
    db.session.add(student)

    student2 = Player(user_id=student2_user.id)
    db.session.add(student2)

    # PAD-215: Player row only — deliberately no Association_CoachPlayer and no
    # Association_PlayerClub.
    student3 = Player(user_id=student3_user.id)
    db.session.add(student3)

    ghost_player = Player(user_id=ghost_user.id)
    db.session.add(ghost_player)

    db.session.flush()

    # ── Club ──────────────────────────────────────────────────────────────────
    club = Club(name="E2E Club", description="Test club", location="Test City")
    db.session.add(club)
    db.session.flush()

    # Associate coach with club
    coach_club = Association_CoachClub(coach_id=coach.id, club_id=club.id)
    db.session.add(coach_club)

    # Associate the no-levels coach with the same club (so player creation works)
    nolevels_coach_club = Association_CoachClub(coach_id=nolevels_coach.id, club_id=club.id)
    db.session.add(nolevels_coach_club)

    # ── Coach levels ──────────────────────────────────────────────────────────
    # Ordering convention (.specflow/specs/levels/coach-levels.spec.md rule 3, PAD-70): lower
    # display_order = STRONGER level, so Intermediate is 1 and Beginner is 2.
    # The seed used to have these inverted, which would have taught any
    # level-adjacency test the wrong ladder direction.
    level_intermediate = CoachLevel(coach_id=coach.id, label="Intermediate", code="I1", display_order=1)
    level_beginner = CoachLevel(coach_id=coach.id, label="Beginner", code="B1", display_order=2)
    db.session.add_all([level_intermediate, level_beginner])
    db.session.flush()

    # ── Evaluation categories ─────────────────────────────────────────────────
    # At least one (legacy) category so the evaluation form renders a scorable rating
    # (PAD-56: without a category, saving is a silent no-op / false success; PAD-403:
    # legacy categories render as 1-5 stars, not a stepper).
    forehand_category = EvaluationCategory(
        coach_id=coach.id,
        name="Forehand",
        # PAD-403: every legacy category (group/competency_group null) is now a
        # 1-5 star scale on both web and iOS.
        scale_min=1,
        scale_max=5,
    )
    db.session.add(forehand_category)
    db.session.flush()

    # ── Coach ↔ Player associations ───────────────────────────────────────────
    assoc = Association_CoachPlayer(
        coach_id=coach.id,
        player_id=student.id,
        level_id=level_beginner.id,
        side="right",
        notes="E2E test player",
    )
    db.session.add(assoc)

    student2_assoc = Association_CoachPlayer(
        coach_id=coach.id,
        player_id=student2.id,
        level_id=level_beginner.id,
        side="left",
        notes="E2E test player 2",
    )
    db.session.add(student2_assoc)

    ghost_assoc = Association_CoachPlayer(
        coach_id=coach.id,
        player_id=ghost_player.id,
        level_id=None,
        side=None,
        notes=None,
    )
    db.session.add(ghost_assoc)

    # ── Bulk filler players (for pagination / search tests) ──────────────────
    # Creates 27 extra players so the coach has 30 total (3 + 27).
    # With PAGE_SIZE=25, the original 3 players end up on page 2 (ordered by id desc).
    filler_players = []
    for i in range(1, 28):
        filler_user = User(
            name=f"Filler Player {i:02d}",
            username=f"filler-player-{i:02d}",
            email=f"filler{i:02d}@test.com",
            password=generate_password_hash("Filler123!"),
            status="active",
        )
        db.session.add(filler_user)
        db.session.flush()
        filler_player = Player(user_id=filler_user.id)
        db.session.add(filler_player)
        db.session.flush()
        filler_players.append(filler_player)
        # Intermediate level (NOT beginner): keeps fillers out of the early
        # invite-queue rounds for the beginner "E2E Academy Class", so
        # e2e-student-2 (beginner) is the first eligible replacement in
        # notification-engine tests. Fillers exist for pagination/search tests
        # where their level is irrelevant.
        filler_assoc = Association_CoachPlayer(
            coach_id=coach.id,
            player_id=filler_player.id,
            level_id=level_intermediate.id,
            side="right",
            notes=f"Filler player {i:02d}",
        )
        db.session.add(filler_assoc)

    db.session.flush()

    # ── Lesson + LessonInstance ───────────────────────────────────────────────
    # Future class (next Monday 10:00) — Lisbon wall-clock like every class
    # time (R-023). Dates come from seed_dates.py (PAD-223).
    today = DATES.today
    class_start = DATES.academy_start
    class_end = DATES.academy_end

    lesson = Lesson(
        title="E2E Academy Class",
        start_datetime=class_start,
        end_datetime=class_end,
        is_recurring=False,
        type="academy",
        max_players=6,
        club_id=club.id,
        color="#6366f1",
        status="active",
    )
    db.session.add(lesson)
    db.session.flush()

    # Associate coach with the lesson (not just the instance). Without this,
    # if the LessonInstance is later deleted (e.g. by the loading-states class
    # delete test), the calendar's load_lessons_for_coach query would not
    # return this Lesson, and downstream tests in other folders would fail to
    # find "E2E Academy Class" on the calendar.
    coach_lesson = Association_CoachLesson(coach_id=coach.id, lesson_id=lesson.id)
    db.session.add(coach_lesson)

    instance = LessonInstance(
        lesson_id=lesson.id,
        start_datetime=class_start,
        end_datetime=class_end,
        max_players=6,
        status="scheduled",
        level_id=level_beginner.id,
        notifications_enabled=True,
        # Required so the calendar's (lesson_id, occ_date) lookup matches.
        original_lesson_occurence_date=class_start.date(),
    )
    db.session.add(instance)
    db.session.flush()

    # Associate coach with instance
    coach_instance = Association_CoachLessonInstance(
        coach_id=coach.id,
        lesson_instance_id=instance.id,
    )
    db.session.add(coach_instance)

    # Enrol the student (mirrors materialisation: invited, not yet confirmed).
    # Needed so the confirm / cancel-attendance flow has a row to operate on.
    academy_presence = _enrol(instance, student, invited=True, confirmed=False)
    # PAD-570 (attendance.confirm rule 27): the student may say "Vou" only once ASKED.
    # The academy class sits 1-7 days out, so under the coach's 48 h timing the ask
    # would open on some weekdays and not others. A reminder attempt makes it asked every
    # day of the week, so the dashboard specs and Maestro flow 23 see Yes / No
    # deterministically. It is a VOIDED round (superseded + expired, PAD-318's shape) with
    # no message: the reminder cap ignores it (reminder-flow.spec still gets its sends),
    # `reminderSentAt` reads messages so attendance-reminder-signal.spec still sees null,
    # and the ask predicate counts any attempt, voided included.
    db.session.add(ReminderAttempt(
        lesson_instance_id=instance.id,
        player_id=student.id,
        presence_id=academy_presence.id,
        number=1,
        sent_at=_utcnow_naive() - timedelta(hours=1),
        superseded=True,
        expired=True,
    ))

    # ── Declined-count class (PAD-71) ─────────────────────────────────────────
    # Next Thursday 16:00. 3 enrolled players out of 4 spots, of which 2 have
    # already DECLINED (presence.status == "absent"). The calendar event card and
    # the class-detail "capacity" field must BOTH show 1/4 — declined students do
    # not occupy a spot. Uses filler players (only referenced by pagination /
    # search specs) so no other spec's fixtures shift.
    declined_start = DATES.declined_start
    declined_end = DATES.declined_end

    declined_lesson = Lesson(
        title="E2E Declined Count Class",
        start_datetime=declined_start,
        end_datetime=declined_end,
        is_recurring=False,
        type="academy",
        max_players=4,
        club_id=club.id,
        color="#f59e0b",
        status="active",
    )
    db.session.add(declined_lesson)
    db.session.flush()

    db.session.add(
        Association_CoachLesson(coach_id=coach.id, lesson_id=declined_lesson.id)
    )

    declined_instance = LessonInstance(
        lesson_id=declined_lesson.id,
        start_datetime=declined_start,
        end_datetime=declined_end,
        max_players=4,
        status="scheduled",
        level_id=level_intermediate.id,
        notifications_enabled=True,
        original_lesson_occurence_date=declined_start.date(),
    )
    db.session.add(declined_instance)
    db.session.flush()

    db.session.add(
        Association_CoachLessonInstance(
            coach_id=coach.id,
            lesson_instance_id=declined_instance.id,
        )
    )

    # 3 enrolled: the first stays pending (still counts), the other 2 declined.
    for idx, declined_member in enumerate(filler_players[:3]):
        _enrol(
            declined_instance, declined_member,
            invited=True, confirmed=idx > 0,
            status="absent" if idx > 0 else None,
            justification="justified" if idx > 0 else None,
        )

    # ── Recurring Lesson (no materialized instance) ────────────────────────────
    # Weekly recurring class on Tuesdays. PAD-223: it starts on the Tuesday
    # AFTER the academy class's Monday, so on a Monday run it is not
    # "tomorrow" and the academy class stays the student's soonest class.
    recurring_start = DATES.recurring_start
    recurring_end = DATES.recurring_end
    recurrence_end_date = DATES.recurring_end_date

    recurring_lesson = Lesson(
        title="E2E Recurring Class",
        start_datetime=recurring_start,
        end_datetime=recurring_end,
        is_recurring=True,
        # Python weekday() (Mon=0, Tue=1) → the app's canonical JS getDay()
        # convention (Sun=0, Mon=1, Tue=2), built in seed_dates.py so Tuesday
        # materializes on Tuesday. See packages/types/src/domain.ts and WEEKDAY_MAP.
        recurrence_rule=DATES.recurring_rule,
        recurrence_end=recurrence_end_date,
        type="academy",
        max_players=4,
        club_id=club.id,
        color="#10b981",
        status="active",
    )
    db.session.add(recurring_lesson)
    db.session.flush()

    # Associate coach with recurring lesson
    coach_recurring = Association_CoachLesson(
        coach_id=coach.id,
        lesson_id=recurring_lesson.id,
    )
    db.session.add(coach_recurring)

    # Enrol the student in the recurring lesson (PAD-64). The lesson has no
    # materialized instance yet; when an occurrence is materialized (e.g. a
    # coach marks attendance), get_or_materialize_instance copies the lesson's
    # players_relations into auto-created Presence rows — so attendance for a
    # recurring occurrence has a participant to record and persist.
    player_recurring = Association_PlayerLesson(
        player_id=student.id,
        lesson_id=recurring_lesson.id,
    )
    db.session.add(player_recurring)

    # ── Pending confirmations class (PAD-78) ──────────────────────────────────
    # A class TOMORROW whose invited students have been notified but have not yet
    # responded. The coach dashboard "pending confirmations" card counts these,
    # and the "send manual notification" button targets exactly this set.
    #   - filler[5] + filler[6]: NotificationEvent status="sent"  -> PENDING
    #   - filler[7]: status="confirmed"                           -> excluded
    #   - filler[8]: status="expired" (declined/timed out)        -> excluded
    # => pending count for tomorrow = 2.
    #
    # NB: deliberately uses *filler* players (only referenced by pagination /
    # search specs), NOT e2e-student / e2e-student-2. The manual-notify E2E test
    # actually fires send_manual_notifications, which posts a system message into
    # the coach<->student direct conversation — using the real students would
    # pollute the conversation the messaging specs (US-57..US-64) depend on.
    #
    # PAD-223: TOMORROW at 12:00–13:00 (was 18:00). On a Sunday run "tomorrow"
    # is the first Monday after today — the slot the availability specs
    # reserve for their 18:00–20:00 blocker — and the two collided.
    pending_students = filler_players[5:7]
    pending_start = DATES.pending_start
    pending_end = DATES.pending_end

    pending_lesson = Lesson(
        title="E2E Pending Confirm Class",
        start_datetime=pending_start,
        end_datetime=pending_end,
        is_recurring=False,
        type="academy",
        max_players=6,
        club_id=club.id,
        color="#A21CAF",
        status="active",
    )
    db.session.add(pending_lesson)
    db.session.flush()

    db.session.add(
        Association_CoachLesson(coach_id=coach.id, lesson_id=pending_lesson.id)
    )

    pending_instance = LessonInstance(
        lesson_id=pending_lesson.id,
        start_datetime=pending_start,
        end_datetime=pending_end,
        max_players=6,
        status="scheduled",
        level_id=level_beginner.id,
        notifications_enabled=True,
        # PAD-597 / B-442: automatic invitations OFF for this instance. The E2E Flask runs the
        # scheduler, and its never-filled-places scan (invitations rule 1c) would otherwise open
        # this class's four free places and invite students every two minutes — more "sent"
        # events on tomorrow's class, and pending-confirmations.spec's "sent: 2" grew with the
        # minutes elapsed before it ran. Manual notifications only check notifications_enabled,
        # so the notify endpoint still reaches the two pending fillers; the open spots stay
        # for class-join-request.spec and open-spot-visibility.spec.
        auto_invites=False,
        original_lesson_occurence_date=pending_start.date(),
    )
    db.session.add(pending_instance)
    db.session.flush()

    db.session.add(
        Association_CoachLessonInstance(
            coach_id=coach.id,
            lesson_instance_id=pending_instance.id,
        )
    )

    # Two pending students (invited + notified, no response yet).
    for pending_member in pending_students:
        _enrol(pending_instance, pending_member, invited=True, confirmed=False)
        db.session.add(
            NotificationEvent(
                coach_id=coach.id,
                lesson_instance_id=pending_instance.id,
                player_id=pending_member.id,
                type="auto",
                round_number=1,
                status="sent",
            )
        )

    # One already-confirmed and one already-declined student — must NOT be counted.
    db.session.add(
        NotificationEvent(
            coach_id=coach.id,
            lesson_instance_id=pending_instance.id,
            player_id=filler_players[7].id,
            type="auto",
            round_number=1,
            status="confirmed",
        )
    )
    db.session.add(
        NotificationEvent(
            coach_id=coach.id,
            lesson_instance_id=pending_instance.id,
            player_id=filler_players[8].id,
            type="auto",
            round_number=1,
            status="expired",
        )
    )
    db.session.flush()


    # ── Attended history (PAD-114) ───────────────────────────────────────────
    # The attendance page (.specflow/specs/attendance/history.spec.md) counts a
    # class as attended when `Presence.status == "present"`. Nothing else in the
    # seed produced such a row, so every chart range and every history list would
    # have been empty and the spec vacuous.
    #
    # Placement rules, so this fixture cannot perturb other specs:
    #   * every instance is at least 8 days old — 8 days back is always in an
    #     EARLIER week than today, so none of these ever appear in the calendar's
    #     default (current) week;
    #   * they hang off their own lesson, and the student is attached to the
    #     INSTANCES only (Presence rows — PAD-301 dropped the shadow junction), never to
    #     the parent Lesson, so no "my classes" list gains an entry;
    #   * `validated=True`, because the coach dashboard's "Pending validation"
    #     KPI counts `Presence.validated == False` — unvalidated rows would have
    #     silently moved a KPI other specs read;
    #   * 11:00 UTC keeps every row far from a midnight day-boundary, which is
    #     where PAD-33's timezone flakiness lived.
    attended_lesson = Lesson(
        title="E2E Attended Class",
        start_datetime=today - timedelta(days=250),
        end_datetime=today - timedelta(days=250) + timedelta(hours=1),
        is_recurring=False,
        type="academy",
        max_players=6,
        club_id=club.id,
        color="#6366f1",
        status="active",
    )
    db.session.add(attended_lesson)
    db.session.flush()

    db.session.add(
        Association_CoachLesson(coach_id=coach.id, lesson_id=attended_lesson.id)
    )

    attended_instances = []
    for attended_start in DATES.attended_starts:
        attended_instance = LessonInstance(
            lesson_id=attended_lesson.id,
            start_datetime=attended_start,
            end_datetime=attended_start + timedelta(hours=1),
            max_players=6,
            status="scheduled",
            level_id=level_beginner.id,
            notifications_enabled=False,
            original_lesson_occurence_date=attended_start.date(),
        )
        db.session.add(attended_instance)
        db.session.flush()

        db.session.add(
            Association_CoachLessonInstance(
                coach_id=coach.id,
                lesson_instance_id=attended_instance.id,
            )
        )
        _enrol(attended_instance, student, invited=True, confirmed=True, status="present", validated=True)
        attended_instances.append(attended_instance)

    # ── Missed-class history (PAD-141) ───────────────────────────────────────
    # The "Faltas" page needs past `status="absent"` presences for e2e-student,
    # and BEFORE this block there were none anywhere for that user: the only
    # absent rows in the seed belonged to filler players on a FUTURE class (the
    # PAD-71 declined-count fixture). Every absence assertion would have passed
    # vacuously against an empty chart — exactly the trap PAD-114 hit when
    # nothing in the seed produced a `status="present"` row.
    #
    # Same precautions as the attended block above, for the same reasons:
    # a dedicated lesson, instance-only attachment, `validated=True` so the
    # coach's "Pending validation" KPI does not move, and 11:00 UTC to stay away
    # from the midnight boundary.
    #
    # Deliberately a MIX of justified and unjustified: `lessons_missed` counts
    # both, so a page that filtered on justification would disagree with the
    # dashboard KPI that links to it, and a single-justification fixture could
    # not detect that.
    #
    # The count (3) is deliberately different from the attended count (5) so a
    # test cannot pass by reading the wrong endpoint and still seeing a
    # plausible number.
    missed_lesson = Lesson(
        title="E2E Missed Class",
        start_datetime=today - timedelta(days=200),
        end_datetime=today - timedelta(days=200) + timedelta(hours=1),
        is_recurring=False,
        type="academy",
        max_players=6,
        club_id=club.id,
        color="#A21CAF",
        status="active",
    )
    db.session.add(missed_lesson)
    db.session.flush()

    db.session.add(
        Association_CoachLesson(coach_id=coach.id, lesson_id=missed_lesson.id)
    )

    missed_instances = []
    for missed_start, justification in DATES.missed_starts:
        missed_instance = LessonInstance(
            lesson_id=missed_lesson.id,
            start_datetime=missed_start,
            end_datetime=missed_start + timedelta(hours=1),
            max_players=6,
            status="scheduled",
            level_id=level_beginner.id,
            notifications_enabled=False,
            original_lesson_occurence_date=missed_start.date(),
        )
        db.session.add(missed_instance)
        db.session.flush()

        db.session.add(
            Association_CoachLessonInstance(
                coach_id=coach.id,
                lesson_instance_id=missed_instance.id,
            )
        )
        _enrol(
            missed_instance, student,
            invited=True, confirmed=True, status="absent", justification=justification, validated=True,
        )
        missed_instances.append(missed_instance)

    # ── Classes awaiting validation (PAD-140) ────────────────────────────────
    # The Presences tab (.specflow/specs/attendance/validation.spec.md) lists
    # classes that have ENDED but whose presences are not yet validated. The
    # PAD-114 fixture above deliberately sets validated=True, so without this
    # block the queue is always empty and any spec over it is vacuous.
    #
    # Placement rules, so this cannot perturb other specs:
    #   * both instances sit in the PREVIOUS Sunday-Saturday (app) week. They must be
    #     past (`end_datetime <= now`) to be validatable, but putting them in
    #     the current week crowds the calendar's default view and flipped
    #     `participant-count-effective.spec.ts` into a compact card layout that
    #     drops the "1/4" count. Same containment rule the PAD-114 fixture uses.
    #     The Presences spec navigates back one week to reach them;
    #   * they hang off their own lesson, with the students attached to that
    #     lesson so they read as enrolled (not guests);
    #   * one class has every student answered ("ready to confirm"), the other
    #     leaves a student silent ("needs your input") — the two states the tab
    #     is built around;
    #   * 11:00 UTC, away from the midnight boundary (PAD-33).
    #
    # These DO add to the coach dashboard's "Pending validation" KPI, which is
    # correct — they are genuinely pending. No spec asserts an exact value for it.
    validation_lesson = Lesson(
        title="E2E Validation Class",
        start_datetime=DATES.validation_lesson_start,
        end_datetime=DATES.validation_lesson_start + timedelta(hours=1),
        is_recurring=False,
        type="academy",
        max_players=6,
        club_id=club.id,
        color="#f59e0b",
        status="active",
    )
    db.session.add(validation_lesson)
    db.session.flush()
    db.session.add(
        Association_CoachLesson(coach_id=coach.id, lesson_id=validation_lesson.id)
    )
    for enrolled in (student, student2):
        db.session.add(
            Association_PlayerLesson(
                player_id=enrolled.id, lesson_id=validation_lesson.id
            )
        )

    # Previous week's Wednesday and Thursday at 11:00 UTC: always in the past,
    # always in an earlier week than today whatever weekday the suite runs on,
    # and away from the midnight boundary (PAD-33).
    for v_start, everyone_answered in DATES.validation_starts:
        v_instance = LessonInstance(
            lesson_id=validation_lesson.id,
            start_datetime=v_start,
            end_datetime=v_start + timedelta(hours=1),
            max_players=6,
            status="scheduled",
            level_id=level_beginner.id,
            notifications_enabled=False,
            original_lesson_occurence_date=v_start.date(),
        )
        db.session.add(v_instance)
        db.session.flush()
        db.session.add(
            Association_CoachLessonInstance(
                coach_id=coach.id, lesson_instance_id=v_instance.id
            )
        )
        for enrolled, answered in ((student, True), (student2, everyone_answered)):
            _enrol(v_instance, enrolled, invited=True, confirmed=answered, status=None, validated=False)

    # ── Notification config ───────────────────────────────────────────────────
    notification_config = NotificationConfig(engine_version="old", 
        coach_id=coach.id,
        auto_notify_enabled=True,
    )
    db.session.add(notification_config)

    # ── Conversation between coach and student (with messages) ───────────────
    # Required by E2E messaging tests (US-57..US-64). Without this, the coach
    # has no conversations to interact with and tests fall through to skip
    # branches.
    conversation = Conversation(
        is_group=False,
        participant_key=Conversation.build_participant_key([coach_user.id, student_user.id]),
    )
    db.session.add(conversation)
    db.session.flush()

    db.session.add(ConversationParticipant(
        conversation_id=conversation.id,
        user_id=coach_user.id,
        last_read_at=_utcnow_naive(),  # coach has read up to now
    ))
    db.session.add(ConversationParticipant(
        conversation_id=conversation.id,
        user_id=student_user.id,
        last_read_at=_utcnow_naive(),
    ))
    db.session.flush()

    coach_msg = Message(
        conversation_id=conversation.id,
        sender_id=coach_user.id,
        text="Welcome to the academy!",
        sent_at=_utcnow_naive() - timedelta(minutes=5),
    )
    db.session.add(coach_msg)
    # Student replies AFTER coach's last_read_at — this counts as unread for the coach.
    student_msg = Message(
        conversation_id=conversation.id,
        sender_id=student_user.id,
        text="Thanks coach!",
        sent_at=_utcnow_naive() + timedelta(seconds=1),
    )
    db.session.add(student_msg)

    # ── Older conversation (coach <-> student 3), last message YESTERDAY ──────
    # PAD-98: the chat list must show the day (not only the time). This
    # conversation's last message is dated to yesterday (midday UTC — safe from
    # midnight/timezone drift) so the list renders a "Yesterday" day label.
    # It is fully read (last_read_at = now) so it does not affect unread badges.
    #
    # Uses student 3, not student 2 (2026-09-09, test-health): student 2 is the
    # notification-engine suite's reminder/invite test subject, so its coach
    # conversation keeps getting a real message mid-run, bumping last_message_at
    # to "today" and failing this test's "Yesterday" assertion whenever those
    # specs happen to run first. Student 3 has no coach/club (PAD-215 fixture)
    # so nothing else ever writes into this conversation.
    yesterday_noon = (_utcnow_naive() - timedelta(days=1)).replace(
        hour=12, minute=0, second=0, microsecond=0
    )
    conversation2 = Conversation(
        is_group=False,
        participant_key=Conversation.build_participant_key([coach_user.id, student3_user.id]),
    )
    db.session.add(conversation2)
    db.session.flush()
    db.session.add(ConversationParticipant(
        conversation_id=conversation2.id,
        user_id=coach_user.id,
        last_read_at=_utcnow_naive(),
    ))
    db.session.add(ConversationParticipant(
        conversation_id=conversation2.id,
        user_id=student3_user.id,
        last_read_at=_utcnow_naive(),
    ))
    db.session.flush()
    db.session.add(Message(
        conversation_id=conversation2.id,
        sender_id=student3_user.id,
        text="See you next week!",
        sent_at=yesterday_noon,
    ))

    # Placed AFTER the two seeded coach conversations above (B-505): conversation 1 must stay
    # e2e-coach <-> e2e-student and 2 coach <-> student 3 — 13 Maestro flows and setup scripts address
    # them by id, and e2e/messaging/seed-conversation-ids.spec.ts holds that.
    # PAD-620: every invitation has its chat message (invitations rule 18 — the engine never leaves an
    # invitation without one), and the "notify pending" nudge re-pushes THAT message. The seeded events
    # used to have none, so the nudge had nothing to re-push. Stamped two days back, older than every
    # other seeded message, so the coach's conversation list keeps its order for the messaging specs.
    from padel_app.services.notification_service import _get_or_create_direct_conversation

    _invite_at = _utcnow_naive() - timedelta(days=2)
    for _event in NotificationEvent.query.filter_by(lesson_instance_id=pending_instance.id).all():
        _player = db.session.get(Player, _event.player_id)
        _conv = _get_or_create_direct_conversation(coach_user.id, _player.user_id)
        _meta = {"notificationEventId": _event.id, "lessonInstanceId": pending_instance.id,
                 "responded": _event.status != "sent"}
        if _event.status == "confirmed":
            _meta["response"] = "yes"
        elif _event.status == "expired":
            _meta["response"] = "no"
        _msg = Message(conversation_id=_conv.id, sender_id=coach_user.id, sent_at=_invite_at,
                       text="Abriu uma vaga na E2E Pending Confirm Class amanhã. Queres vir?",
                       message_type="notification_invite", msg_metadata=_meta)
        db.session.add(_msg)
        db.session.flush()
        _event.message_id = _msg.id

    # ── Coach "Next 7 days" fixture (PAD-343) ────────────────────────────────
    # "E2E Upcoming Class": the class the coach dashboard's upcoming list is
    # asserted on. The academy class cannot be — on a Monday it is 7 days out and
    # a run before 10:00 does not list it. Dates and the invariants they keep are
    # in seed_dates.py and test_seed_dates.py. Placement rules:
    #   * created LAST, so every existing lesson and instance id stays put
    #     (proactive-decline and class-detail-privacy read instance ids 1 and 2);
    #   * two filler players fill both seats, so it raises no empty-seats card in
    #     the coach's needs-you queue and touches no e2e-student view;
    #   * 09:00–10:00 is clear of every slot the specs book on next Monday
    #     (07:00, 10:00 academy, 10:30, 12:00, 13:00, 15:00, 18:00–20:00, 19:00,
    #     19:15) and leaves pad282's 08:00 block free on a Sunday run.
    upcoming_lesson = Lesson(
        title="E2E Upcoming Class",
        start_datetime=DATES.upcoming_start,
        end_datetime=DATES.upcoming_end,
        is_recurring=False,
        type="academy",
        max_players=2,
        club_id=club.id,
        color="#0891B2",
        status="active",
    )
    db.session.add(upcoming_lesson)
    db.session.flush()
    db.session.add(Association_CoachLesson(coach_id=coach.id, lesson_id=upcoming_lesson.id))
    upcoming_instance = LessonInstance(
        lesson_id=upcoming_lesson.id,
        start_datetime=DATES.upcoming_start,
        end_datetime=DATES.upcoming_end,
        max_players=2,
        status="scheduled",
        level_id=level_beginner.id,
        notifications_enabled=True,
        original_lesson_occurence_date=DATES.upcoming_start.date(),
    )
    db.session.add(upcoming_instance)
    db.session.flush()
    db.session.add(
        Association_CoachLessonInstance(coach_id=coach.id, lesson_instance_id=upcoming_instance.id)
    )
    for upcoming_member in filler_players[20:22]:
        _enrol(upcoming_instance, upcoming_member, invited=True, confirmed=True)

    # ── Evaluation history (PAD-362; off by default, see the function) ────────
    db.session.flush()
    seed_e2e_evaluation_history(student2_assoc, forehand_category)

    # ── Yesterday's class with a class-linked record (PAD-376, review F1) ─────
    # The class panel shows a participant's MOST RECENT record for the occurrence
    # (Q28); when that record is from an earlier day it is drawn read-only above
    # the form, and the first tap today makes today's record the most recent one.
    # Nothing in the seed produced that state, so the "earlier-day card does not
    # move the form" rule had no fixture on web or iOS. A one-off class YESTERDAY
    # at 15:00 (a slot no other seeded class uses), materialised, with E2E Student
    # Two present and validated (the "Pending validation" KPI does not move) and one
    # Forehand rating filed in that occurrence's record on that day. Student Two
    # because their specs read counts from the server, never a literal; E2E
    # Student's attended count (PAD-114) is pinned at 5 and must not move.
    yesterday_start = (today - timedelta(days=1)).replace(hour=15)
    eval_yesterday_lesson = Lesson(
        title="E2E Eval Yesterday Class",
        start_datetime=yesterday_start,
        end_datetime=yesterday_start + timedelta(hours=1),
        is_recurring=False,
        type="academy",
        max_players=4,
        club_id=club.id,
        color="#0ea5e9",
        status="active",
    )
    db.session.add(eval_yesterday_lesson)
    db.session.flush()
    db.session.add(Association_CoachLesson(coach_id=coach.id, lesson_id=eval_yesterday_lesson.id))
    eval_yesterday_instance = LessonInstance(
        lesson_id=eval_yesterday_lesson.id,
        start_datetime=yesterday_start,
        end_datetime=yesterday_start + timedelta(hours=1),
        max_players=4,
        status="scheduled",
        level_id=level_beginner.id,
        notifications_enabled=False,
        original_lesson_occurence_date=yesterday_start.date(),
    )
    db.session.add(eval_yesterday_instance)
    db.session.flush()
    db.session.add(Association_CoachLessonInstance(coach_id=coach.id, lesson_instance_id=eval_yesterday_instance.id))
    _enrol(eval_yesterday_instance, student2, invited=True, confirmed=True, status="present", validated=True)
    from padel_app.services import evaluation_record_service as evaluation_records
    eval_yesterday_record = evaluation_records.get_or_create_record(
        student2_assoc.id, day=yesterday_start.date(), lesson_instance_id=eval_yesterday_instance.id
    )
    evaluation_records.upsert_rating(
        eval_yesterday_record, forehand_category.id, 5, evaluated_at=yesterday_start + timedelta(minutes=30)
    )

    # PAD-630 (auth.login rule 13): every seeded account has a country, as a real one does, so the
    # once-after-sign-in country prompt never covers the screens the specs and flows drive. A spec
    # that needs the prompt clears one account's country itself.
    for seeded in User.query.filter(User.country.is_(None)).all():
        seeded.country = "PT"

    # ── Commit ────────────────────────────────────────────────────────────────
    # PAD-637 (auth.legal-catch-up): a seeded account has accepted the Terms and has a birth date, as
    # every account completed today does — otherwise every login would land on the catch-up screen.
    # A spec that needs the catch-up clears these on its own user.
    from datetime import date as _date
    from padel_app.services.registration_service import record_terms_acceptance
    for _u in User.query.filter(User.status == "active").all():
        if _u.terms_accepted_at is None:
            record_terms_acceptance(_u, _utcnow_naive())
        if _u.birth_date is None:
            _u.birth_date = _date(1990, 1, 1)

    # PAD-637 (auth.legal-catch-up): an account as it stood before the Terms were recorded and before
    # the birth-date rule — active, no Terms record, no birth date — so Maestro flow 259 sees the
    # catch-up screen at login. Created after the loop above (which would fill it) and after every
    # other seeded row, so no id another spec or flow relies on moves; no coach, club or conversation.
    # Flow 259 accepts the Terms on it, so it is pending again only after a reseed.
    legacy_user = User(
        name="E2E Legacy Student",
        username="e2e-legacy-student",
        email="e2e-legacy-student@test.com",
        password=generate_password_hash("E2eLegacy123!"),
        status="active",
        language="en",
        country="PT",
    )
    db.session.add(legacy_user)
    db.session.flush()
    db.session.add(Player(user_id=legacy_user.id))
    db.session.commit()
    # PAD-839 (dashboard.student-setup-guide wave 1): the setup guide's first-login sheet opens over a
    # student's dashboard until it is hidden. Every seeded student starts hidden, so no existing spec
    # or Maestro flow meets the sheet; the guide's own specs create their students fresh.
    _guide_hidden_at = _utcnow_naive()
    for _seeded in User.query.filter(User.id.in_(db.session.query(Player.user_id))).all():
        _seeded.setup_guide_hidden_at = _guide_hidden_at
    db.session.commit()
    # PAD-944: every coach on prod is on the new engine (drained 24 Nov 2026), and the old engine's tick
    # and daily pass are retired (notifications.config rule 18). The seeded coach is switched too, through
    # the real switch, after its classes exist (a config made while it has classes would stay ``old``,
    # CONFIG-84). The coaches with no classes get a new-engine config on first use (CONFIG-83).
    from padel_app.services.engine_switch import switch_coach

    _adopted = switch_coach(coach.id)
    print("[seed] Done. Created:")
    print(f"  Coach: {coach_user.username} / E2eCoach123! (new engine, {len(_adopted)} sessions adopted)")
    print(f"  Student 1: {student_user.username} / E2eStudent123!")
    print(f"  Student 2: {student2_user.username} / E2eStudent2123!")
    print(f"  Legacy student (PAD-637 catch-up): {legacy_user.username} / E2eLegacy123!")
    print(f"  Eval yesterday class (PAD-376): instance {eval_yesterday_instance.id} at {yesterday_start}, record {eval_yesterday_record.id} for Student Two")
    print(f"  Club: {club.name}")
    print(f"  Lesson instance: {instance.id} at {instance.start_datetime}")
    print(f"  Upcoming (coach next-7-days) instance: {upcoming_instance.id} '{upcoming_lesson.title}' at {DATES.upcoming_start} (2/2)")
    print(f"  Recurring lesson: {recurring_lesson.id} '{recurring_lesson.title}' (weekly on Tue, {recurring_start} - {recurrence_end_date})")
    print(f"  Declined-count instance: {declined_instance.id} '{declined_lesson.title}' at {declined_start} (3 enrolled, 2 declined, max 4)")
    print(f"  Conversation {conversation.id} (coach<->student) with 2 messages (1 unread for coach)")
    print(f"  Conversation {conversation2.id} (coach<->student3) last message yesterday (read)")
    print(
        f"  Attended history (PAD-114): {len(attended_instances)} past instances of "
        f"'{attended_lesson.title}' with presence status=present for {student_user.username}"
    )
    print(
        f"  Missed history (PAD-141): {len(missed_instances)} past instances of "
        f"'{missed_lesson.title}' with presence status=absent for {student_user.username} "
        f"(2 justified, 1 unjustified)"
    )
