"""calendar.student-blockers rule 27 (the owner's words of 20 Dec 2026): before a save that will mark classes, the
student is warned. Each save route has a preview that runs the save's own code in a dry run (the model mixin
flushes, nothing commits, everything is rolled back: ``unit_of_work.dry_run``), so the rows it reads are the rows
the save would write and its refusals are the save's refusals. It answers what that save would mark now
(``blocker_decline_service.classes_to_mark``, rules 19-20) and writes nothing: no block row, no presence, no
engine request, no message (the marking step and rule 24's give-back are not run)."""
from padel_app.models import CalendarBlock
from padel_app.services.blocker_covered_service import snapshot
from padel_app.services.blocker_decline_service import classes_to_mark
from padel_app.tools.unit_of_work import dry_run


def _own_blocker(user, block_id, is_student):
    row = CalendarBlock.query.filter_by(id=block_id, user_id=user.id).first()
    return row is not None and row.blocks_auto_invitations is True and is_student


def preview_create(user, data):
    """``POST /availability_blockers``."""
    from padel_app.services.student_availability_service import create_student_blocker

    with dry_run():
        block = create_student_blocker(user.id, data)
        return classes_to_mark(user, [], [snapshot(block)])


def preview_update(user, block_id, data):
    """``PUT /availability_blockers/{id}``: only what the edit newly covers (rule 20)."""
    from padel_app.services.student_availability_service import update_student_blocker

    row = CalendarBlock.query.filter_by(id=block_id, user_id=user.id).first()
    before = [snapshot(row)] if row is not None else []
    with dry_run():
        block = update_student_blocker(block_id, user.id, data)
        return classes_to_mark(user, before, [snapshot(block)])


def preview_calendar_block(user, block_id, data, *, is_student):
    """``PUT /calendar_block/{id}``: any block that is not the student's own blocker previews nothing."""
    from padel_app.services.calendar_service import edit_event_service

    marks = _own_blocker(user, block_id, is_student)
    before = [snapshot(CalendarBlock.query.get(block_id))] if marks else []
    with dry_run():
        block = edit_event_service(block_id, user.id, data)
        if not (marks and block.blocks_auto_invitations):
            return []
        return classes_to_mark(user, before, [snapshot(block)])


def preview_schedule(user, schedule_id, data):
    """``PUT /availability_schedules/{id}``: the rows the schedule would hold against the rows it holds now."""
    from padel_app.services.student_availability_service import parse_schedule

    before = [snapshot(b) for b in CalendarBlock.query.filter_by(user_id=user.id, schedule_id=schedule_id).all()]
    with dry_run():
        rows = parse_schedule(user.id, schedule_id, data)
        return classes_to_mark(user, before, [snapshot(r) for r in rows])


def preview_reschedule(user, block_id, data, *, is_student):
    """``POST /reschedule_block/{id}``: a split row keeps the horizon of the row it came from (rule 19)."""
    from padel_app.services.calendar_service import reschedule_block_service

    marks = _own_blocker(user, block_id, is_student)
    before = snapshot(CalendarBlock.query.get(block_id)) if marks else None
    with dry_run():
        rows = reschedule_block_service(block_id, user.id, data)
        if not (marks and rows):
            return []
        return classes_to_mark(user, [before], [snapshot(r, horizon_first=before.horizon_first) for r in rows])
