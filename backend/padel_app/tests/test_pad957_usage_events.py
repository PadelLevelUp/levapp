"""PAD-957 (client.usage-events rules 7-9, 12): the usage-events route, its switch, the keyed id, the
opt-out and its bounds. Nothing leaves the server unless the switch is on and a key is set; the
forwarder is patched, so no test reaches PostHog.
"""
import hashlib
import hmac
import json
import logging
from unittest.mock import patch

import pytest
from flask_jwt_extended import create_access_token

from padel_app.models import User
from padel_app.sql_db import db

ROUTE = "/api/app/usage-events"
OPT_OUT = "/api/app/me/usage-events"
SECRET = "test-usage-secret"
KEY = "phc_test_project_key"
SESSION = "3f2b9c1e-6a4d-4e8b-9f00-1234567890ab"
UA = "LevAppTest/9.9 (UA-MARKER)"
IP = "203.0.113.77"


@pytest.fixture(autouse=True)
def _jwt(app):
    app.config["JWT_SECRET_KEY"] = "test-jwt-secret"


@pytest.fixture
def student(app):
    with app.app_context():
        user = User(username="pad957-student", name="Usage Student", password="x")
        db.session.add(user)
        db.session.commit()
        return user.id


def _auth(app, user_id):
    with app.app_context():
        return {"Authorization": f"Bearer {create_access_token(identity=str(user_id))}"}


def _switch_on(app):
    app.config.update(USAGE_EVENTS_ENABLED=True, POSTHOG_PROJECT_KEY=KEY, USAGE_EVENTS_ID_SECRET=SECRET)


def _batch(*events, session=SESSION):
    return {"session": session, "platform": "web", "appVersion": "2026.12.10", "locale": "pt-PT",
            "events": list(events)}


def _post(client, body, headers=None):
    res = client.post(ROUTE, json=body, headers={**(headers or {}), "User-Agent": UA},
                      environ_base={"REMOTE_ADDR": IP})
    res.close()  # runs the after-response forward (rule 8)
    return res


SCREEN = {"name": "screen_viewed", "props": {"screen": "player_detail"}}


@pytest.mark.criterion("CLIENT-USAGE-EVENTS-5")
@pytest.mark.parametrize("config", [
    {},                                                                 # nothing set: off
    {"USAGE_EVENTS_ENABLED": True},                                     # on, no key, no secret
    {"USAGE_EVENTS_ENABLED": True, "POSTHOG_PROJECT_KEY": KEY},         # on, no secret
    {"USAGE_EVENTS_ENABLED": False, "POSTHOG_PROJECT_KEY": KEY, "USAGE_EVENTS_ID_SECRET": SECRET},
])
def test_with_the_switch_off_nothing_is_sent_anywhere(app, client, student, config):
    for k in ("USAGE_EVENTS_ENABLED", "POSTHOG_PROJECT_KEY", "USAGE_EVENTS_ID_SECRET"):
        app.config.pop(k, None)
    app.config.update(config)
    with patch("padel_app.services.usage_events.requests.post") as post:
        signed_in = _post(client, _batch(SCREEN), _auth(app, student))
        signed_out = _post(client, _batch(SCREEN))
    assert signed_in.status_code == 202 and signed_out.status_code == 202
    post.assert_not_called()


@pytest.mark.criterion("CLIENT-USAGE-EVENTS-6")
def test_the_server_forwards_only_catalogued_events_and_properties(app, client, student):
    _switch_on(app)
    with patch("padel_app.services.usage_events.requests.post") as post:
        res = _post(client, _batch(
            SCREEN,
            {"name": "not_an_event", "props": {}},
            {"name": "availability_block_created", "props": {"recurring": True, "note": "free text"}},
        ), _auth(app, student))
    assert res.status_code == 202
    post.assert_called_once()
    url = post.call_args.args[0] if post.call_args.args else post.call_args.kwargs["url"]
    assert url == "https://eu.i.posthog.com/batch/"
    body = post.call_args.kwargs["json"]
    assert body["api_key"] == KEY
    names = [e["event"] for e in body["batch"]]
    assert names == ["screen_viewed", "availability_block_created"]
    block = body["batch"][1]["properties"]
    assert block["recurring"] is True and "note" not in block
    common = body["batch"][0]["properties"]
    assert common["platform"] == "web" and common["role"] == "student" and common["locale"] == "pt-PT"
    assert common["app_version"] == "2026.12.10" and common["session"] == SESSION


@pytest.mark.criterion("CLIENT-USAGE-EVENTS-7")
def test_the_person_is_a_keyed_hash_and_no_ip_or_user_agent_leaves(app, client, student):
    _switch_on(app)
    expected = hmac.new(SECRET.encode(), str(student).encode(), hashlib.sha256).hexdigest()
    with patch("padel_app.services.usage_events.requests.post") as post:
        _post(client, _batch(SCREEN), _auth(app, student))
        _post(client, _batch(SCREEN, session="another-session-0001"), _auth(app, student))
    first, second = (c.kwargs["json"]["batch"][0] for c in post.call_args_list)
    assert first["distinct_id"] == expected == second["distinct_id"]
    assert first["distinct_id"] != str(student)
    raw = json.dumps(post.call_args_list[0].kwargs["json"])
    assert IP not in raw and "UA-MARKER" not in raw and "$ip" not in raw
    assert first["properties"]["$geoip_disable"] is True


@pytest.mark.criterion("CLIENT-USAGE-EVENTS-7")
def test_a_signed_out_batch_has_no_person_only_the_session(app, client):
    _switch_on(app)
    with patch("padel_app.services.usage_events.requests.post") as post:
        _post(client, _batch(SCREEN))
    event = post.call_args.kwargs["json"]["batch"][0]
    assert event["properties"]["role"] == "anonymous"
    assert event["distinct_id"] == SESSION
    assert event["properties"]["$process_person_profile"] is False


@pytest.mark.criterion("CLIENT-USAGE-EVENTS-8")
def test_an_opted_out_users_events_are_dropped(app, client, student):
    _switch_on(app)
    auth = _auth(app, student)
    assert client.get(OPT_OUT, headers=auth).get_json() == {"optOut": False}
    assert client.put(OPT_OUT, json={"optOut": True}, headers=auth).get_json() == {"optOut": True}
    with patch("padel_app.services.usage_events.requests.post") as post:
        _post(client, _batch(SCREEN), auth)
    post.assert_not_called()
    assert client.put(OPT_OUT, json={"optOut": False}, headers=auth).get_json() == {"optOut": False}
    with patch("padel_app.services.usage_events.requests.post") as post:
        _post(client, _batch(SCREEN), auth)
    post.assert_called_once()


def test_the_opt_out_needs_a_signed_in_user_and_a_boolean(app, client, student):
    assert client.get(OPT_OUT).status_code == 401
    assert client.put(OPT_OUT, json={"optOut": "yes"}, headers=_auth(app, student)).status_code == 400


@pytest.mark.criterion("CLIENT-USAGE-EVENTS-11")
def test_the_events_route_is_bounded(app, client):
    _switch_on(app)
    with patch("padel_app.services.usage_events.requests.post") as post:
        assert _post(client, _batch(*([SCREEN] * 51))).status_code == 400
        big = _batch({"name": "screen_viewed", "props": {"screen": "x" * 70_000}})
        assert _post(client, big).status_code == 413
        assert _post(client, {"events": "nope"}).status_code == 400
        assert _post(client, _batch(SCREEN, session="not a session id!")).status_code == 400
    post.assert_not_called()


@pytest.mark.criterion("CLIENT-USAGE-EVENTS-11")
def test_the_events_route_is_throttled_per_ip(app, client):
    app.config["AUTH_RATE_LIMIT_ENABLED"] = True
    app.config["AUTH_RATE_LIMIT_USAGE_EVENTS"] = "2/60"
    with patch("padel_app.services.usage_events.requests.post"):
        codes = [_post(client, _batch(SCREEN)).status_code for _ in range(3)]
    assert codes == [202, 202, 429]


@pytest.mark.criterion("CLIENT-USAGE-EVENTS-11")
def test_no_log_line_holds_an_event_or_the_keyed_id(app, client, student, caplog):
    _switch_on(app)
    keyed = hmac.new(SECRET.encode(), str(student).encode(), hashlib.sha256).hexdigest()
    caplog.set_level(logging.DEBUG)
    with patch("padel_app.services.usage_events.requests.post", side_effect=RuntimeError("down")):
        res = _post(client, _batch({"name": "screen_viewed", "props": {"screen": "player_detail"}}),
                    _auth(app, student))
    assert res.status_code == 202
    logged = "\n".join(r.getMessage() for r in caplog.records)
    assert "usage events" in logged  # the failure is logged, by count and reason only
    assert "player_detail" not in logged and keyed not in logged and SESSION not in logged
