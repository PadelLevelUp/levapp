"""PAD-765 — semi-automatic approval prompts on the class (semi-auto-approval rules 11, 12).

Prod, 2026-10-27: one class had two pending prompts from two declines a week apart. The class
sheet showed only the newest (rule 12 said "the newest pending bundle"), so the older spot was
invisible there for six days. The older spot was then filled by an accepted join request, and its
prompt stayed `pending` with the Assistant message still asking (rule 11 only applied at decision
time). Students are cases 7-13.
"""
import pytest
from datetime import datetime

from padel_app.sql_db import db
from padel_app.tests.test_semi_auto_approval import (
    _create_pending_prompt,
    _patched_io,
    _seed_world,
)


def _two_declines(prefix, **world_kw):
    world = _seed_world(prefix, n_candidates=2, enrolled=3, **world_kw)
    (_, case7), (_, case8) = world["enrolled"][0], world["enrolled"][1]
    first = _create_pending_prompt(world, case7)   # the older decline, its own bundle
    second = _create_pending_prompt(world, case8)  # a later decline, a second bundle
    assert first[2]["bundleId"] != second[2]["bundleId"]
    return world, first, second


def _message_for(prompt):
    from padel_app.models import Message
    return db.session.get(Message, prompt.message_id)


@pytest.mark.criterion("NOTIFICATIONS-SEMI-AUTO-APPROVAL-19")
def test_a_coach_add_that_fills_the_class_resolves_the_prompt(app):
    """The route the sheet uses: the coach adds a student, the class is full, the spot closes."""
    from padel_app.models.replacement_approval_prompt import ReplacementApprovalPrompt
    from padel_app.models.vacancy import Vacancy
    from padel_app.services.lesson_service import enrol

    with app.app_context():
        world = _seed_world("pl4", n_candidates=1, enrolled=2, max_players=2)
        _, case7 = world["enrolled"][0]
        vacancy, prompt, _bundle = _create_pending_prompt(world, case7)
        _, case11 = world["candidates"][0]
        with _patched_io():
            enrol(case11.id, world["instance"], "coach")
        db.session.commit()
        assert db.session.get(Vacancy, vacancy.id).status == "filled"
        assert db.session.get(ReplacementApprovalPrompt, prompt.id).status == "stale"


@pytest.mark.criterion("NOTIFICATIONS-SEMI-AUTO-APPROVAL-19")
def test_a_spot_that_expires_resolves_its_prompt(app):
    from padel_app.models.replacement_approval_prompt import ReplacementApprovalPrompt
    from padel_app.services.replacement_approval_service import resolve_prompts_for

    with app.app_context():
        world = _seed_world("pl5", n_candidates=1, enrolled=2)
        _, case12 = world["enrolled"][0]
        vacancy, prompt, _bundle = _create_pending_prompt(world, case12)
        vacancy.status = "expired"
        resolve_prompts_for(vacancy)
        db.session.commit()
        assert db.session.get(ReplacementApprovalPrompt, prompt.id).status == "stale"
        assert _message_for(prompt).msg_metadata["vacancies"][0]["resolved"] == "expired"

