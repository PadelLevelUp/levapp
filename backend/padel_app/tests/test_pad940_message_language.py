"""PAD-940: automatic messages go out in the coach's (or the recipient's) language.

notifications.message-templates rules 28-31 and messaging.push-notifications rule 14a. The case behind
it: a Portuguese coach whose stored templates still held the English built-in of
``waiting_list_confirm`` from before Portuguese defaults existed; the key was not in the editor, so the
coach could not see it, and every save of the editor kept it.
"""
import ast
import pathlib
import re
from datetime import timedelta

import pytest

from padel_app.invitation_engine import effects as fx
from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import NOW, _seed

RETIRED_EN = "You're on the waiting list! We'll let you know if a spot opens."
RETIRED_PT = "Estás na lista de espera! Avisamos-te se abrir uma vaga."


@pytest.fixture()
def pushes(monkeypatch):
    """Every push title, by module; nothing leaves the test."""
    from padel_app.services import replacement_approval_service, system_messages
    from padel_app.utils import expo_push, push_notifications

    sent = []

    def record(*args, **kw):
        sent.append(kw.get("title"))

    monkeypatch.setattr(push_notifications, "send_push_notification", record)
    monkeypatch.setattr(system_messages, "send_push_notification", record, raising=False)
    monkeypatch.setattr(replacement_approval_service, "send_push_notification", record)
    monkeypatch.setattr(expo_push, "send_expo_push_to_user", lambda *a, **k: None)
    return sent


def _coach_language(coach_id, language):
    from padel_app.models import Coach, User

    db.session.get(User, db.session.get(Coach, coach_id).user_id).language = language
    db.session.commit()


def _user(player_id):
    from padel_app.models.players import Player

    return db.session.get(Player, int(player_id)).user_id


def _coach_texts_to(coach_user_id, student_user_id):
    from padel_app.models import Conversation, ConversationParticipant, Message

    convs = {p.conversation_id for p in ConversationParticipant.query.filter_by(user_id=student_user_id)}
    convs &= {p.conversation_id for p in ConversationParticipant.query.filter_by(user_id=coach_user_id)}
    return [m.text for m in Message.query.filter(Message.conversation_id.in_(convs),
                                                 Message.sender_id == coach_user_id).order_by(Message.id)]


def _sorry_then_waiting_list(app, client, store, session, late, coach_user):
    """The ticket's flow on the new engine: the late student says yes to an invitation whose place was
    taken (the engine's sorry, sent through the outbox: the waiting-list offer), then yes to the offer."""
    from flask_jwt_extended import create_access_token

    from padel_app.models import EngineInvitation
    from padel_app.services.engine_outbox import send_effect
    from padel_app.services.engine_store import dispatch
    from padel_app.services.notification_service import respond_to_waiting_list

    invitation = EngineInvitation.query.filter_by(lesson_instance_id=int(session), player_id=int(late)).one().id
    app.config["JWT_SECRET_KEY"] = "test-secret"
    headers = {"Authorization": f"Bearer {create_access_token(identity=str(_user(late)))}"}
    answer = client.post("/api/app/notify/respond", json={"invitationId": invitation, "action": "yes"},
                         headers=headers)
    assert answer.get_json()["action"] == "sorry"
    dispatch(send_effect, now=NOW)
    assert respond_to_waiting_list(int(session), "yes", _user(late), now=NOW)["action"] == "added_to_waiting_list"
    return _coach_texts_to(coach_user, _user(late))


def _seed_sorry(app, monkeypatch, stored=None, language="pt"):
    """A new-engine session with one open place, two students invited to it, the first placed."""
    from padel_app.models.coaches import Coach
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.tests.helpers import pin_clock
    from padel_app.tests.test_pad918_engine_respond import _invited

    pin_clock(monkeypatch, NOW)
    store, (session,), (_, first, late) = _seed(app, players=3, capacity=2, side="right")
    coach_id = store.coach_of(session)
    db.session.add(NotificationConfig(engine_version="old", coach_id=coach_id, auto_notify_enabled=True, message_templates=stored))
    db.session.commit()
    _coach_language(coach_id, language)
    with store.unit((session,)):
        store.apply([_invited(store, session, s) for s in (first, late)])
    with store.unit((session,)):
        store.apply([fx.Placed(session, NOW, first, "R", "invitation")])
    return store, session, late, coach_id, db.session.get(Coach, coach_id).user_id


@pytest.mark.criterion("NOTIFICATIONS-MESSAGE-TEMPLATES-39")
@pytest.mark.parametrize("language", ["pt", "en"])
def test_the_waiting_list_flow_speaks_the_coachs_language(app, client, monkeypatch, pushes, language):
    from padel_app.models.notification_config import DEFAULT_MESSAGE_TEMPLATES, DEFAULT_MESSAGE_TEMPLATES_PT

    ours, other = ((DEFAULT_MESSAGE_TEMPLATES_PT, DEFAULT_MESSAGE_TEMPLATES) if language == "pt"
                   else (DEFAULT_MESSAGE_TEMPLATES, DEFAULT_MESSAGE_TEMPLATES_PT))
    with app.app_context():
        store, session, late, _, coach_user = _seed_sorry(app, monkeypatch, language=language)
        texts = _sorry_then_waiting_list(app, client, store, session, late, coach_user)
    assert ours["waiting_list_offer"] in texts
    assert texts[-1] == ours["waiting_list_confirm"]
    assert not {other["waiting_list_offer"], other["waiting_list_confirm"]} & set(texts)


@pytest.mark.criterion("NOTIFICATIONS-MESSAGE-TEMPLATES-42")
def test_a_stored_retired_confirmation_reads_in_the_coachs_language(app, client, monkeypatch, pushes):
    from padel_app.models.notification_config import (
        DEFAULT_MESSAGE_TEMPLATES,
        DEFAULT_MESSAGE_TEMPLATES_PT,
        NotificationConfig,
    )
    from padel_app.services.notification_service import get_config_dict

    near_miss = RETIRED_PT.replace("!", ".", 1)
    with app.app_context():
        store, session, late, coach_id, coach_user = _seed_sorry(
            app, monkeypatch, stored={"waiting_list_confirm": RETIRED_EN, "decline": "Ok"}, language="pt")
        texts = _sorry_then_waiting_list(app, client, store, session, late, coach_user)
        assert texts[-1] == DEFAULT_MESSAGE_TEMPLATES_PT["waiting_list_confirm"]
        assert RETIRED_EN not in texts
        assert get_config_dict(coach_id)["messageTemplates"]["waiting_list_confirm"] == \
            DEFAULT_MESSAGE_TEMPLATES_PT["waiting_list_confirm"]
        assert db.session.get(NotificationConfig, NotificationConfig.query.filter_by(coach_id=coach_id).one().id) \
            .message_templates == {"waiting_list_confirm": RETIRED_EN, "decline": "Ok"}, "nothing rewritten"

        config = NotificationConfig(engine_version="old", coach_id=0, message_templates={"waiting_list_confirm": RETIRED_PT})
        assert config.get_message_templates("en")["waiting_list_confirm"] == DEFAULT_MESSAGE_TEMPLATES["waiting_list_confirm"]
        assert config.get_message_templates("pt")["waiting_list_confirm"] == DEFAULT_MESSAGE_TEMPLATES_PT["waiting_list_confirm"]
        assert config.message_templates == {"waiting_list_confirm": RETIRED_PT}
        own = NotificationConfig(engine_version="old", coach_id=0, message_templates={"waiting_list_confirm": near_miss})
        assert own.get_message_templates("pt")["waiting_list_confirm"] == near_miss
        assert own.get_message_templates("en")["waiting_list_confirm"] == near_miss


@pytest.mark.criterion("NOTIFICATIONS-MESSAGE-TEMPLATES-40")
def test_a_nameless_student_is_not_called_there_in_portuguese(app):
    from padel_app.models.notification_config import DEFAULT_MESSAGE_TEMPLATES, DEFAULT_MESSAGE_TEMPLATES_PT
    from padel_app.services.notification_service import _format_template
    from padel_app.services.message_text import template_variables

    with app.app_context():
        pt = _format_template(DEFAULT_MESSAGE_TEMPLATES_PT["invite"], **template_variables(None, None, "pt"))
        en = _format_template(DEFAULT_MESSAGE_TEMPLATES["invite"], **template_variables(None, None, "en"))
    assert pt.startswith("Olá, abriu uma vaga"), pt
    assert "there" not in pt
    assert en.startswith("Hey there,"), en


def _keys_resolved_by_name():
    """Every template key a backend sending path resolves by a literal name."""
    root = pathlib.Path(__file__).resolve().parents[1]
    keys = set()
    for path in root.rglob("*.py"):
        if "tests" in path.parts or "migrations" in path.parts:
            continue
        for node in ast.walk(ast.parse(path.read_text())):
            if not isinstance(node, ast.Call):
                continue
            name = getattr(node.func, "id", None) or getattr(node.func, "attr", None)
            args = node.args
            if name == "resolve_message_template" and len(args) >= 2:
                arg = args[1]
            elif (name in ("text", "to_student") and args and isinstance(node.func, ast.Attribute)
                  and getattr(node.func.value, "id", None) in ("ctx", "self")):
                arg = args[0] if name == "text" else (args[1] if len(args) > 1 else None)
            else:
                continue
            if isinstance(arg, ast.Constant) and isinstance(arg.value, str) and re.fullmatch(r"[a-z_]+", arg.value):
                keys.add(arg.value)
    return keys


@pytest.mark.criterion("NOTIFICATIONS-MESSAGE-TEMPLATES-41")
def test_every_template_key_has_a_built_in_in_every_language(app):
    from padel_app.models.notification_config import (
        DEFAULT_MESSAGE_TEMPLATES,
        DEFAULT_MESSAGE_TEMPLATES_PT,
        NotificationConfig,
        default_templates_for_locale,
    )
    from padel_app.services.user_service import SUPPORTED_LANGUAGES

    assert set(DEFAULT_MESSAGE_TEMPLATES) == set(DEFAULT_MESSAGE_TEMPLATES_PT)
    for defaults in (DEFAULT_MESSAGE_TEMPLATES, DEFAULT_MESSAGE_TEMPLATES_PT):
        assert all(isinstance(t, str) and t.strip() for t in defaults.values())
    by_language = {lang: default_templates_for_locale(lang) for lang in SUPPORTED_LANGUAGES}
    assert by_language["pt"] is DEFAULT_MESSAGE_TEMPLATES_PT and by_language["en"] is DEFAULT_MESSAGE_TEMPLATES
    assert set(SUPPORTED_LANGUAGES) == {"pt", "en"}, "a new app language needs its own default dict"

    resolved = _keys_resolved_by_name()
    assert {"waiting_list_confirm", "waiting_list_offer", "coach_no_candidate", "waiting_list_added"} <= resolved
    assert resolved <= set(DEFAULT_MESSAGE_TEMPLATES), resolved - set(DEFAULT_MESSAGE_TEMPLATES)
    with app.app_context():
        for lang in SUPPORTED_LANGUAGES:
            merged = NotificationConfig(engine_version="old", coach_id=0, message_templates=None).get_message_templates(lang)
            assert all(merged[k].strip() for k in resolved)


@pytest.mark.criterion("MESSAGING-PUSH-NOTIFICATIONS-43")
@pytest.mark.parametrize("language,no_candidate,approval", [
    ("pt", "Ninguém para convidar", "Aprovação de substituição pendente"),
    ("en", "Nobody left to invite", "Replacement approval needed"),
])
def test_automatic_push_words_follow_the_recipients_language(app, monkeypatch, pushes, language, no_candidate,
                                                             approval):
    from padel_app.invitation_engine.snapshot import SpotType
    from padel_app.services.engine_outbox import send_effect
    from padel_app.services.engine_store import dispatch
    from padel_app.services.notification_service import _ensure_vacancy_for_player
    from padel_app.services.replacement_approval_service import create_approval_prompts
    from padel_app.tests import test_pad919_engine_simulation as sim
    from padel_app.tests.test_semi_auto_approval import _mark_absent, _seed_world

    with app.app_context():
        # the new engine's no-candidate alert
        store, (a,), _ = _seed(app)
        _coach_language(store.coach_of(a), language)
        with store.unit((a,)):
            store.apply([fx.CoachAlert(a, NOW, reason="no_candidate", spot_type=SpotType("R", 1), spots=1)])
        dispatch(send_effect, now=NOW)
        assert pushes[-1] == no_candidate

        # the old engine's approval prompt
        world = _seed_world(f"pad940{language}", enrolled=2, n_candidates=1, max_players=2)
        _coach_language(world["coach"].id, language)
        _, alice = world["enrolled"][0]
        _mark_absent(world["instance"], alice)
        freed = _ensure_vacancy_for_player(world["instance"], world["coach"].id, alice.id)
        create_approval_prompts([freed], world["instance"], world["coach"].id, world["config"])
        assert pushes[-1] == approval


@pytest.mark.criterion("MESSAGING-PUSH-NOTIFICATIONS-43")
@pytest.mark.parametrize("language,approval", [("pt", "Aprovação de substituição pendente"),
                                               ("en", "Replacement approval needed")])
def test_the_new_engine_approval_push_follows_the_coachs_language(app, semi, monkeypatch, pushes, language,
                                                                   approval):
    from padel_app.services.engine_store import dispatch
    from padel_app.tests import test_pad919_engine_simulation as sim

    with app.app_context():
        store, a, (reg, x, y, z) = sim._semi_session(app)
        _coach_language(store.coach_of(a), language)
        dispatch(lambda row: None, now=sim.PLAN_AT)
        sim._request(store, a, 3, sim._two_types(x, y), f"{a}:r940:3:h", 1)
        dispatch(sim._send, now=sim.PLAN_AT)
    assert pushes == [approval]


from padel_app.tests.test_pad919_engine_simulation import semi  # noqa: E402,F401  (the fixture)
