"""PAD-966 (notifications.manual NM4, MANUAL-19): every cause the backend can put in a notify route's
``blocked`` list has its own group in the client's map (``frontend/packages/config/src/notify-blocked.ts``
``OWN_GROUP``), and each group's text exists in pt and en.

On 8 Dec 2026 the engine refused a manual invitation with ``no_open_spot``; the client did not know the
cause and showed it as "marcou-se como indisponível". The causes are read from the backend's own source,
never listed by hand here, so a cause added there without a client text fails this test.
"""
from __future__ import annotations

import inspect
import json
import re
import typing
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]          # backend/padel_app
REPO = Path(__file__).resolve().parents[3]
CLIENT_MAP = REPO / "frontend/packages/config/src/notify-blocked.ts"
LOCALES = REPO / "frontend/src/locales"

#: Every module that writes a ``"cause": "<x>"`` into a ``blocked`` row.
CAUSE_WRITERS = (
    "modules/notification_engine_api.py",
    "services/student_availability_service.py",
    "services/student_notification_preferences.py",
    "services/notification_service.py",
)

#: The client's texts per group: groups worded by ``REFUSAL_NOTICE_KEYS`` and the older ones.
OLDER_GROUP_KEYS = {
    "unavailable": "unavailable.blocked_one",
    "optedOut": "notify.blockedByPreference",
    "alreadyInvited": "notify.alreadyInvited",
    "alreadyConfirmed": "notify.remindAlreadyConfirmed",
    "notComing": "notify.remindNotComing",
    "reminderLimit": "notify.remindLimitReached",
}


def _backend_causes() -> set[str]:
    from padel_app.invitation_engine import messages, planner
    from padel_app.invitation_engine.effects import RefusalCode

    causes: set[str] = set()
    for rel in CAUSE_WRITERS:
        causes |= set(re.findall(r'"cause":\s*"(\w+)"', (BACKEND / rel).read_text()))
    # The engine's refusals of a coach's invitation (NM1): every refusal code coach_invites names.
    codes = set(typing.get_args(RefusalCode))
    causes |= {w for w in re.findall(r'"(\w+)"', inspect.getsource(planner.coach_invites)) if w in codes}
    # The engine's reasons for not asking (class-reminders-manual rule 6).
    causes |= set(re.findall(r'reason = "(\w+)"', inspect.getsource(messages.coach_ask)))
    return causes


def _client_map() -> dict[str, str]:
    text = CLIENT_MAP.read_text()
    block = re.search(r"(?:export )?const OWN_GROUP[^{]*\{(.*?)\n\};", text, re.S)
    assert block, "OWN_GROUP not found in notify-blocked.ts"
    return dict(re.findall(r"(\w+):\s*\"(\w+)\"", block.group(1)))


def _refusal_keys() -> dict[str, str]:
    text = CLIENT_MAP.read_text()
    block = re.search(r"export const REFUSAL_NOTICE_KEYS = \{(.*?)\n\}", text, re.S)
    assert block, "REFUSAL_NOTICE_KEYS not found in notify-blocked.ts"
    return {g: k.removeprefix("calendar.") for g, k in re.findall(r"(\w+):\s*\"([\w.]+)\"", block.group(1))}


def _lookup(tree: dict, dotted: str):
    node = tree
    for part in dotted.split("."):
        if not isinstance(node, dict) or part not in node:
            return None
        node = node[part]
    return node


@pytest.mark.criterion("NOTIFICATIONS-MANUAL-19")
def test_every_blocked_cause_the_backend_returns_has_a_client_text():
    causes = _backend_causes()
    # The causes of 8 Dec's case and of NM1 must be among what the source reading finds, or it is broken.
    assert {"unavailable", "preference", "already_invited", "no_open_spot", "already_in_class",
            "same_hour", "already_confirmed", "not_coming", "reminder_limit"} <= causes, causes

    groups = _client_map()
    missing = sorted(causes - set(groups))
    assert not missing, f"causes the backend can return with no client group in OWN_GROUP: {missing}"

    keys = {**OLDER_GROUP_KEYS, **_refusal_keys()}
    assert "other" in keys, "the neutral group has no text"
    for lang in ("pt", "en"):
        tree = json.loads((LOCALES / lang / "calendar.json").read_text())["calendar"]
        for group in set(groups.values()) | {"other"}:
            assert group in keys, f"group {group} has no text key"
            text = _lookup(tree, keys[group])
            assert isinstance(text, str) and text.strip(), f"{lang}: no text at calendar.{keys[group]} ({group})"
            if group != "unavailable":
                assert not re.search(r"indispon|unavailable", text, re.I), f"{lang}: {group} reads as unavailable"
