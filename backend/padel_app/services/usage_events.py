"""client.usage-events (PAD-957): the server side of usage events, behind a switch that is off.

- Rule 7: forwarded only when ``USAGE_EVENTS_ENABLED`` is on and a PostHog project key and the id secret are
  set. Unset is off; the route answers the same either way and nothing leaves.
- Rule 8: the server is the only sender. Each event is checked against the catalogue (an unknown event is
  dropped, an undeclared property removed, a value of the wrong type removed); the person is an HMAC of the
  user id with the server secret; a signed-out batch has only its session. No IP address or user agent is
  forwarded, and PostHog's geo capture is turned off. The forward runs after the response and never fails it.
- Rule 9: an opted-out user's events are dropped before anything is forwarded.
- Rule 12: no log line holds an event, a property or the keyed id; only counts and a reason.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import re
from functools import lru_cache
from pathlib import Path

import requests
from flask import current_app

log = logging.getLogger(__name__)

CATALOGUE_PATH = Path(__file__).resolve().parents[1] / "data" / "usage_events_catalogue.json"
MAX_EVENTS = 50
MAX_BODY_BYTES = 64 * 1024
FORWARD_TIMEOUT_SECONDS = 2

_SESSION = re.compile(r"^[A-Za-z0-9-]{8,64}$")
_APP_VERSION = re.compile(r"^[A-Za-z0-9._+-]{1,40}$")
_LOCALE = re.compile(r"^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$")
_PLATFORMS = ("web", "ios", "android")


class BadBatch(ValueError):
    """The batch is malformed (400)."""


@lru_cache(maxsize=1)
def catalogue() -> dict:
    return json.loads(CATALOGUE_PATH.read_text(encoding="utf-8"))


def enabled() -> bool:
    """Rule 7: on only when the switch, the key and the secret are all set. Never raises."""
    cfg = current_app.config
    return bool(cfg.get("USAGE_EVENTS_ENABLED")) and bool(cfg.get("POSTHOG_PROJECT_KEY")) and bool(
        cfg.get("USAGE_EVENTS_ID_SECRET")
    )


def _valid(spec: dict, value) -> bool:
    kind = spec.get("type")
    if kind == "enum":
        return isinstance(value, str) and value in spec.get("values", ())
    if kind == "boolean":
        return isinstance(value, bool)
    if kind in ("count", "duration"):
        return isinstance(value, int) and not isinstance(value, bool) and value >= 0
    return False


def sanitise(name, props) -> dict | None:
    """Rules 1 and 4: the event's declared properties with values of their declared type; None if unknown."""
    declared = catalogue()["events"].get(name) if isinstance(name, str) else None
    if declared is None:
        return None
    props = props if isinstance(props, dict) else {}
    return {key: props[key] for key, spec in declared.items() if key in props and _valid(spec, props[key])}


def parse_batch(body) -> dict:
    """The batch's common fields and its events, or BadBatch. Does not filter events (that is ``build``)."""
    if not isinstance(body, dict):
        raise BadBatch("not an object")
    events = body.get("events")
    if not isinstance(events, list) or not events:
        raise BadBatch("no events")
    if len(events) > MAX_EVENTS:
        raise BadBatch("too many events")
    session = body.get("session")
    if not isinstance(session, str) or not _SESSION.match(session):
        raise BadBatch("bad session")
    platform = body.get("platform")
    if platform not in _PLATFORMS:
        raise BadBatch("bad platform")
    version = body.get("appVersion")
    locale = body.get("locale")
    return {
        "session": session,
        "platform": platform,
        "app_version": version if isinstance(version, str) and _APP_VERSION.match(version) else None,
        "locale": locale if isinstance(locale, str) and _LOCALE.match(locale) else None,
        "events": events,
    }


def keyed_id(user_id: int) -> str:
    """Rule 8: the person's id for PostHog, an HMAC-SHA256 of the user id with the server secret."""
    secret = current_app.config["USAGE_EVENTS_ID_SECRET"].encode()
    return hmac.new(secret, str(user_id).encode(), hashlib.sha256).hexdigest()


def role_of(user) -> str:
    if user is None:
        return "anonymous"
    return "coach" if user.role == "coach" else "student"


def build(batch: dict, user) -> list[dict]:
    """The PostHog events for a parsed batch: catalogued only, with rule 3's common properties."""
    if user is not None:
        distinct_id, person = keyed_id(user.id), True
    else:
        distinct_id, person = batch["session"], False
    common = {
        "platform": batch["platform"],
        "app_version": batch["app_version"],
        "role": role_of(user),
        "locale": batch["locale"],
        "session": batch["session"],
        "$geoip_disable": True,
        "$process_person_profile": person,
    }
    out = []
    for raw in batch["events"]:
        if not isinstance(raw, dict):
            continue
        props = sanitise(raw.get("name"), raw.get("props"))
        if props is None:
            continue
        event = {"event": raw["name"], "distinct_id": distinct_id, "properties": {**props, **common}}
        at = raw.get("at")
        if isinstance(at, str) and len(at) <= 40:
            event["timestamp"] = at
        out.append(event)
    return out


def forward(events: list[dict], api_key: str, host: str) -> None:
    """Send one batch to PostHog. Runs after the response; a failure is logged by count only and dropped."""
    if not events:
        return
    try:
        requests.post(
            f"{host.rstrip('/')}/batch/",
            json={"api_key": api_key, "batch": events},
            timeout=FORWARD_TIMEOUT_SECONDS,
        )
    except Exception as exc:  # noqa: BLE001 — rule 6: a failed send is dropped, never surfaced
        log.warning("usage events: forward of %d events failed (%s)", len(events), type(exc).__name__)
