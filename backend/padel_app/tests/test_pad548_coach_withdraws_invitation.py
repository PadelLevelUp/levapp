"""PAD-548 — calendar.event-detail rules 16–18 and notifications.invitations rule 19 (numbering
unconfirmed): each invitee shows one outcome, the coach's answer says who gave it, and the coach
can withdraw a live invitation.

A withdrawal is a third terminal outcome beside the student's "no" and the retire-by-fill: the
row is retired as `_close_vacancy` retires (bubble "Vaga preenchida"), `answer` stays NULL, and
every automatic path treats the student as declined for that occurrence. The vacancy stays open
and the decline follow-up asks the next candidate at once.
"""
import os
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from padel_app.tests.test_pad493_invitations_run_twice import NOW

_POSTGRES_ONLY = pytest.mark.skipif(
    os.getenv("LEVAPP_TEST_DB", "sqlite").strip().lower() != "postgres",
    reason="a lock is only visible with two real connections",
)


def _messages_to(player_id):
    from padel_app.models import ConversationParticipant, Message
    from padel_app.models.players import Player

    uid = Player.query.get(player_id).user_id
    convs = {c.conversation_id for c in ConversationParticipant.query.filter_by(user_id=uid).all()}
    return [m for m in Message.query.order_by(Message.id).all() if m.conversation_id in convs]


# ── rule 16: the outcome table ────────────────────────────────────────────────

@pytest.mark.parametrize("status,answer,withdrawn,vacancy_status,expected", [
    ("confirmed", "yes", None, "filled", "accepted"),
    ("expired", "no", None, "open", "declined"),
    ("expired", None, NOW, "open", "withdrawn"),
    ("sent", None, None, "open", "pending"),
    ("queued", None, None, "open", "pending"),
    ("expired", "yes", None, "filled", "spot_filled"),   # a late yes
    ("expired", None, None, "filled", "spot_filled"),    # retired because someone else took it
    ("expired", None, None, "expired", "expired"),       # the class started with nobody taking it
    ("expired", None, None, None, "expired"),            # a manual invitation that lapsed
])
def test_the_serializer_decides_the_outcome_in_rule_16s_order(status, answer, withdrawn, vacancy_status, expected):
    from padel_app.serializers.lesson import invitation_outcome

    vacancy = SimpleNamespace(status=vacancy_status) if vacancy_status else None
    event = SimpleNamespace(status=status, answer=answer, withdrawn_by_coach_at=withdrawn, vacancy=vacancy)
    assert invitation_outcome(event) == expected


# ── rule 19: the withdrawal ───────────────────────────────────────────────────


# ── rule 9: who answered ──────────────────────────────────────────────────────


# ── Postgres: a withdrawal racing the student's yes ───────────────────────────


# ── #576 review: one commit, and the bubble edit published by it, before the follow-up ──

from padel_app.tests.test_pad499_publish_after_commit import trail  # noqa: E402,F401  (fixture)
