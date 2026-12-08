"""notifications.message-templates rules 18–19 (PAD-549): the {day} placeholder and the preview.
PAD-561 / B-463: the next-week form carries the preposition ("na próxima", "no próximo")."""
import json
from pathlib import Path
from datetime import datetime

import pytest
from flask_jwt_extended import create_access_token

from padel_app.tests.test_player_claim_merge import _coach, _student

WED = datetime(2026, 10, 7, 10, 0)     # a Wednesday, club wall clock


@pytest.mark.parametrize("start, pt, en", [
    (datetime(2026, 10, 7, 18, 0), "hoje", "today"),
    (datetime(2026, 10, 8, 18, 0), "amanhã", "tomorrow"),
    (datetime(2026, 10, 9, 18, 0), "esta sexta-feira", "this Friday"),   # PAD-939: never "depois de amanhã"
    (datetime(2026, 10, 10, 9, 0), "este sábado", "this Saturday"),
    (datetime(2026, 10, 11, 9, 0), "este domingo", "this Sunday"),
    (datetime(2026, 10, 12, 18, 0), "na próxima segunda-feira", "next Monday"),
    (datetime(2026, 10, 16, 18, 0), "na próxima sexta-feira", "next Friday"),
    (datetime(2026, 10, 18, 18, 0), "no próximo domingo", "next Sunday"),
    (datetime(2026, 10, 19, 18, 0), "dia 19/10", "19/10"),
    (datetime(2026, 10, 6, 18, 0), "dia 06/10", "06/10"),
])
@pytest.mark.criterion("NOTIFICATIONS-MESSAGE-TEMPLATES-3")
def test_the_day_reads_like_a_person_would(app, start, pt, en):
    from padel_app.services.message_text import format_relative_day

    with app.app_context():
        assert format_relative_day(start, "pt", now=WED) == pt
        assert format_relative_day(start, "en", now=WED) == en


SUN = datetime(2026, 11, 22, 19, 0)    # a Sunday, 19:00 club wall clock (the coach's invitation time)


@pytest.mark.criterion("NOTIFICATIONS-MESSAGE-TEMPLATES-43")
def test_two_days_on_names_the_weekday(app):
    """PAD-939 (rule 18): two days on is the weekday in the this-week form, also from a Sunday, so a
    Sunday invitation for a Tuesday class never reads "depois de amanhã" nor "na próxima terça-feira"."""
    from datetime import timedelta

    from padel_app.models.notification_config import DEFAULT_MESSAGE_TEMPLATES_PT
    from padel_app.services.message_text import _format_template, format_relative_day

    cases = [
        (datetime(2026, 11, 22, 21, 0), "hoje", "today"),
        (datetime(2026, 11, 23, 9, 0), "amanhã", "tomorrow"),
        (datetime(2026, 11, 24, 9, 0), "esta terça-feira", "this Tuesday"),
    ]
    with app.app_context():
        for start, pt, en in cases:
            assert format_relative_day(start, "pt", now=SUN) == pt
            assert format_relative_day(start, "en", now=SUN) == en
        assert format_relative_day(datetime(2026, 10, 9, 18, 0), "pt", now=WED) == "esta sexta-feira"
        assert format_relative_day(datetime(2026, 11, 23, 9, 0), "pt", now=SUN - timedelta(days=1)) == "esta segunda-feira"
        for weekday in range(7):                                   # every send weekday, two days on
            now = SUN + timedelta(days=weekday + 1)
            for locale in ("pt", "en"):
                said = format_relative_day(now + timedelta(days=2), locale, now=now)
                assert not any(w in said for w in ("depois de amanhã", "day after tomorrow", "próxim", "next")), said
                assert said.startswith(("esta ", "este ", "this ")), said
        for offset in range(-3, 30):
            for now in (SUN, WED):
                start = now + timedelta(days=offset)
                assert "depois de amanhã" not in format_relative_day(start, "pt", now=now)
                assert "day after tomorrow" not in format_relative_day(start, "en", now=now)
        text = _format_template(DEFAULT_MESSAGE_TEMPLATES_PT["invite"], name="Ana", date="24/11", time="09:00",
                                day=format_relative_day(datetime(2026, 11, 24, 9, 0), "pt", now=SUN))
        assert text == "Olá Ana, abriu uma vaga esta terça-feira 24/11 às 09:00. Queres vir?"


@pytest.mark.criterion("NOTIFICATIONS-MESSAGE-TEMPLATES-3")
def test_from_a_friday_a_monday_three_days_on_is_next_week(app):
    from padel_app.services.message_text import format_relative_day

    with app.app_context():
        assert format_relative_day(datetime(2026, 10, 12, 18, 0), "pt", now=datetime(2026, 10, 9, 23, 59)) == "na próxima segunda-feira"


@pytest.mark.criterion("NOTIFICATIONS-MESSAGE-TEMPLATES-3")
def test_the_day_is_computed_when_the_message_renders(app, monkeypatch):
    """Rule 18: at send time, on the club clock. A message held past midnight says "hoje"."""
    from padel_app.services import message_text as mt
    from padel_app.models import LessonInstance

    inst = LessonInstance(start_datetime=datetime(2026, 10, 8, 18, 0), end_datetime=datetime(2026, 10, 8, 19, 0))
    with app.app_context():
        monkeypatch.setattr(mt, "utcnow_naive", lambda: datetime(2026, 10, 7, 21, 0))   # 22:00 Lisbon, Wed
        assert mt.class_placeholders(inst, "pt")["day"] == "amanhã"
        monkeypatch.setattr(mt, "utcnow_naive", lambda: datetime(2026, 10, 7, 23, 30))  # 00:30 Lisbon, Thu
        assert mt.class_placeholders(inst, "pt")["day"] == "hoje"
        text = mt._format_template("Abriu uma vaga para {day} às {time}!", time="18:00",
                                   **mt.class_placeholders(inst, "pt"))
        assert text == "Abriu uma vaga para hoje às 18:00!"


@pytest.fixture
def coach_auth(app):
    app.config["JWT_SECRET_KEY"] = "test-jwt-secret"
    cu, _, _, _ = _coach(app)
    with app.app_context():
        return {"Authorization": f"Bearer {create_access_token(identity=str(cu))}"}


def test_the_preview_renders_through_the_real_formatter(client, coach_auth):
    res = client.post("/api/app/notify/template_preview", headers=coach_auth,
                      json={"template": "Olá {name}, abriu vaga para {day} às {time} ({court}). Aula de {level}."})
    assert res.status_code == 200
    body = res.get_json()
    assert body["text"] == f"Olá Ana, abriu vaga para amanhã às 18:00 ({body['examples']['court']}). Aula de {body['examples']['level']}."
    assert "{" not in body["text"]
    assert set(body["examples"]) == {"name", "level", "weekday", "time", "type", "date", "court", "day", "class", "when", "side",
                                    "duration", "club", "reason"}


def test_the_preview_is_for_coaches_and_takes_a_string(app, client, coach_auth):
    su, _ = _student(app, username="s549")
    with app.app_context():
        student = {"Authorization": f"Bearer {create_access_token(identity=str(su))}"}
    assert client.post("/api/app/notify/template_preview", headers=student, json={"template": "x"}).status_code == 403
    assert client.post("/api/app/notify/template_preview", headers=coach_auth, json={"template": 5}).status_code == 400


def test_the_help_steers_coaches_to_a_sentence_the_field_fits():
    """PAD-561 (rule 19): "para {day}" reads "para na próxima…" now, so the help names a shape that fits."""
    root = Path(__file__).resolve().parents[3] / "frontend" / "src" / "locales"
    for lang, needle in (("pt", "A aula é {day} às {time}"), ("en", "The class is {day} at {time}")):
        text = json.loads((root / lang / "settings.json").read_text())["settings"]["templates"]["help"]["fields"]["day"]
        assert needle in text, (lang, text)
        assert ", a próxima segunda-feira" not in text and " next Monday, or the date" not in text
