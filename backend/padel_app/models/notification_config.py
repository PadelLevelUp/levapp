from sqlalchemy import Boolean, Column, DateTime, Float, ForeignKey, Integer, JSON, String, text
from sqlalchemy.orm import relationship

from padel_app.sql_db import db


def _switched_now_when_new(context):
    """notifications.config rule 18 (PAD-944): a row inserted on `new` without its switch instant gets now."""
    if context.get_current_parameters().get("engine_version") == "new":
        from padel_app.utils.dates import utcnow_naive

        return utcnow_naive()
    return None
from padel_app import model


DEFAULT_PRIORITY_CRITERIA = [
    {"id": "level", "label": "Level", "enabled": True},
    {"id": "justified_misses", "label": "Aulas por repor", "enabled": True},
    {"id": "attendance", "label": "Attendance", "enabled": True},
    {"id": "playing_side", "label": "Playing Side", "enabled": False},
    # PAD-132: reads users.status (account activation) — the id is a stored
    # wire identifier and stays; the label says what it checks.
    {"id": "subscription_status", "label": "Account status", "enabled": False},
]

DEFAULT_RESTRICTIONS = {
    "maxSimultaneous": {"enabled": True, "value": 3},
    "maxTotal": {"enabled": True, "value": 10},
    "minTimeBeforeClass": {"enabled": False, "value": 30},
    "maxInvitesPerStudentPerDay": {"enabled": False, "value": 3},
    "quietHours": {"enabled": False, "start": "22:00", "end": "07:00"},
    "maxInactiveTime": {"enabled": True, "value": 120},
    "excludedPlayers": {"enabled": False, "playerIds": []},
    # PAD-132: "exclude inactive accounts" — reads users.status, never payment.
    "excludeUnpaidSubscription": {"enabled": False},
    # PAD-523 (rule 6e): "do not invite a student who already has a class that day".
    # PAD-685 (rule 6e): ON by default (owner decision 2026-10-20), still switchable off.
    "noSameDayClass": {"enabled": True},
    # Hours before class start after which a student cancellation is flagged
    # as a late cancellation (spot is still freed). Plain scalar (hours).
    "cancellationDeadlineHours": 24,
}

DEFAULT_NOTIFICATION_GROUPS = [
    {"id": "same_level", "label": "Same level", "enabled": True},
    {"id": "recent_absences", "label": "Recent absences", "enabled": True},
    {"id": "justified_absences", "label": "Justified absences", "enabled": True},
    {"id": "all_students", "label": "All students", "enabled": True},
]

# PAD-830 (notifications.message-templates rule 20): no default names the class level; `{level}`
# stays a placeholder a coach can write into their own text.
DEFAULT_MESSAGE_TEMPLATES = {
    "invite": "Hey {name}, we have an opening in the class next {weekday} at {time}. Do you want to come?",
    "confirm": "Great! I'm counting on you! See you there 🎾",
    "decline": "No problem, see you next time!",
    "spot_filled": "Sorry, this place was filled already! I'll get back to you if something else opens up.",
    "reminder": "Hey {name}, just a reminder that you have class this {weekday} at {time}. Are you coming?",
    "reminder_followup": "Hey {name}, still haven't heard back — do you have a spot for the class this {weekday} at {time}?",
    "reminder_confirmed": "Great, see you then! 🎾",
    "reminder_declined": "Got it, thanks for letting us know!",
    "waiting_list_offer": "This spot was just taken, but we can put you on the waiting list and notify you if another opens up. Interested?",
    # PAD-678 (#4): leads with the outcome, so a "yes" that left the student on the list never
    # reads as a place. A coach who saved the template editor keeps their stored text.
    "waiting_list_confirm": "You're on the waiting list. You don't have a place yet; we'll let you know if a spot opens.",
    # PAD-446: the waiting list is asked first (group 0); `{side}` names the spot's side only when it has one.
    "waiting_list_invite": "Hey {name}, you're on the waiting list for the class on {weekday} at {time}{side}, and a spot just opened. You're asked first: do you want it?",
    # PAD-330: the coach put this student in a class. `{when}` already carries
    # its own leading space (" on <weekday> at <time>") and is empty for a class
    # with no start time, which `_format_template` tidies up.
    "added_to_class": "Hi {name}, I've added you to {class}{when}. See you there! 🎾",
    # PAD-489 (notifications.reminders rule 22): a class created after its reminder time; the
    # student is counted as coming and told so. No question in it.
    "added_to_class_coming": "Hi {name}, I've added you to {class}{when}. You're counted as coming. If you can't make it, tell me in the app. 🎾",
    "class_cancelled": "Hi {name}, your class on {weekday} at {time} has been cancelled. Reason given by your coach: {reason}. Sorry for the inconvenience!",
    # PAD-928 (notifications.message-templates rule 24): the coach took the student off one date, or
    # off a recurring class from a date on. An empty {club} leaves "()", which the formatter removes.
    "removed_from_class": "Hi {name}, you've been removed from the class on {weekday}, {date}, at {time} ({club}). If you have any questions, talk to your coach.",
    "removed_from_series": "Hi {name}, you've been removed from the {weekday} {time} class ({club}) and are no longer booked for its upcoming classes. If you have any questions, talk to your coach.",
    # The new engine (notifications.message-templates, new-engine section N1-N2; PAD-916's outbox): a
    # waiting-list student it placed, a side it set, and the coach's nobody-left-to-invite alert.
    "waiting_list_added": "Hi {name}, a spot opened in the class on {weekday} at {time} and you were on the waiting list, so you're in{side}. If you can't make it, let me know. 🎾",
    "side_moved": "Hi {name}, in the class on {weekday} at {time} you'll play on the {sideName} side. See you there!",
    "coach_no_candidate": "{class} on {weekday} at {time}: {count} open spot(s){side} and nobody left to invite automatically.",
}

#: PAD-815 (notifications.message-templates rule 27): invite, confirm, decline, reminder,
#: reminder_followup, reminder_confirmed, reminder_declined, waiting_list_offer, waiting_list_invite
#: and added_to_class are the reference coach's texts the owner approved on 26 Nov 2026, byte for
#: byte ("Toop!" included). No migration and no read-time mapping: a stored text stays as saved.
DEFAULT_MESSAGE_TEMPLATES_PT = {
    "invite": "Olá {name}, abriu uma vaga {day} {date} às {time}. Queres vir?",
    "confirm": "Toop! Contamos contigo. Até {day}! 🎾",
    "decline": "Tranquilo, fica para a próxima!",
    "spot_filled": "Desculpa, esta vaga já foi preenchida! Aviso-te se abrir outra.",
    "reminder": "Olá {name}, só para lembrar que tens aula {day} às {time}. Contamos contigo?",
    "reminder_followup": "Consegues vir {day}?",
    "reminder_confirmed": "Confirmado!",
    "reminder_declined": "Vale, então não conto contigo {day}.",
    "waiting_list_offer": "Esta vaga foi preenchida, mas podemos pôr-te na lista de espera e avisar-te se abrir outra. Queres?",
    "waiting_list_confirm": "Ficaste em lista de espera. Ainda não tens lugar; avisamos-te se abrir uma vaga.",
    "waiting_list_invite": "Olá {name}, estás na lista de espera da aula de {day} às {time}{side} e abriu uma vaga. Consegues vir?",
    "added_to_class": "Olá {name}, adicionei-te a {class}{when}. Obrigado! 🎾",
    "added_to_class_coming": "Olá {name}, adicionei-te a {class}{when}. A tua presença fica já confirmada. Se não puderes vir, avisa-me na app. 🎾",
    "class_cancelled": "Olá {name}, a tua aula de {weekday} às {time} foi cancelada. Motivo indicado pelo professor: {reason}. Pedimos desculpa pelo incómodo!",
    "removed_from_class": "Olá {name}, foste removido da aula de {weekday}, {date}, às {time} ({club}). Qualquer dúvida, fala com o teu treinador.",
    "removed_from_series": "Olá {name}, foste removido da turma de {weekday} às {time} ({club}) e já não estás inscrito nas próximas aulas. Qualquer dúvida, fala com o teu treinador.",
    "waiting_list_added": "Olá {name}, abriu uma vaga na aula de {weekday} às {time} e estavas na lista de espera, por isso já estás inscrito{side}. Se não puderes ir, avisa. 🎾",
    "side_moved": "Olá {name}, na aula de {weekday} às {time} vais jogar do lado {sideName}. Até já!",
    "coach_no_candidate": "{class} na {weekday} às {time}: {count} vaga(s) por preencher{side} e já não há ninguém para convidar automaticamente.",
}


#: PAD-840 (notifications.message-templates rule 26): the cancellation defaults before ``{reason}``. The
#: web editor saves the whole resolved set, so a coach who ever saved holds one of these as their text.
#: It is read as today's default, never rewritten in the database: the release before this one would
#: send a raw ``{reason}`` to students while a deploy rolls, or after a rollback.
_RETIRED_DEFAULTS = {
    "class_cancelled": {
        "Hi {name}, your class on {weekday} at {time} has been cancelled. Sorry for the inconvenience!":
            DEFAULT_MESSAGE_TEMPLATES["class_cancelled"],
        "Olá {name}, a tua aula de {weekday} às {time} foi cancelada. Pedimos desculpa pelo incómodo!":
            DEFAULT_MESSAGE_TEMPLATES_PT["class_cancelled"],
    },
}


#: PAD-940 (notifications.message-templates rule 29): stored copies of these retired built-ins read as
#: today's built-in of the COACH'S locale, not of the copy's. The key was not in the editor before rule
#: 28, so a stored copy is only the editor's save of the whole resolved set, never the coach's choice
#: (unlike rule 27's ten editable keys); a coach saved before PAD-39 held the English one whatever their
#: language. Read-time only: nothing stored is rewritten.
_RETIRED_IN_ANY_LOCALE = {
    "waiting_list_confirm": {
        "You're on the waiting list! We'll let you know if a spot opens.",
        "Estás na lista de espera! Avisamos-te se abrir uma vaga.",
    },
}

def default_templates_for_locale(locale):
    return DEFAULT_MESSAGE_TEMPLATES_PT if (locale or "pt").startswith("pt") else DEFAULT_MESSAGE_TEMPLATES


def _is_blank_template(value) -> bool:
    """True when a stored template can't produce a message body.

    Covers the three ways a template ends up unusable: the key was never saved
    (``None``), the coach cleared the textarea (``""`` / whitespace only), or the
    JSON holds a non-string (legacy data, bad payload).
    """
    return not isinstance(value, str) or not value.strip()


def resolve_message_template(templates, key, locale=None) -> str:
    """Resolve one template key to non-empty text (PAD-67).

    ``templates`` is whatever the caller has on hand — normally the dict from
    :meth:`NotificationConfig.get_message_templates`, but call sites also pass a
    raw defaults dict. Whenever the stored value is missing or blank/whitespace-
    only, fall back to the built-in default for ``locale`` so an automatic
    message is never delivered empty.
    """
    value = (templates or {}).get(key)
    if not _is_blank_template(value):
        return value
    fallback = default_templates_for_locale(locale).get(key)
    if not _is_blank_template(fallback):
        return fallback
    # Unknown key with no built-in default — the caller must not send anything.
    return ""


DEFAULT_INVITATION_GROUPS = [
    {
        "id": "1",
        "rules": [
            {"attribute": "level", "operation": "same_as_vacancy"},
            {"attribute": "side", "operation": "same_as_vacancy"},
        ],
    },
    {
        "id": "2",
        "rules": [{"attribute": "level", "operation": "same_as_vacancy"}],
    },
    {"id": "3", "rules": []},
]

#: notifications.config rule 14: the floor of maxInactiveTime, the same as the clients' stepper.
MIN_INACTIVE_MINUTES = 15

DEFAULT_TIEBREAKERS = [
    {"id": "unjustified_absences", "label": "Fewest unjustified absences", "enabled": True},
    {"id": "justified_absences", "label": "Most justified absences", "enabled": True},
    {"id": "attendance_rate", "label": "Highest attendance rate", "enabled": True},
    {"id": "playing_side_match", "label": "Matching playing side", "enabled": False},
    {"id": "subscription_status", "label": "Active account", "enabled": False},
]

# Hours before a class start after which a student cancellation is flagged as a
# late cancellation. Students may still cancel (and the spot is still freed), but
# the resulting Presence is marked late_cancellation=True. Stored in the
# ``restrictions`` JSON under ``cancellationDeadlineHours``. Default 24h.
DEFAULT_CANCELLATION_DEADLINE_HOURS = 24

DEFAULT_REMINDER_TIMING = {"type": "hours_before", "value": 48}
DEFAULT_INVITATION_START_TIMING = {"type": "hours_before", "value": 24}
# How many reminders to send each student, and how far apart, when they
# don't respond. Stored alongside ``firstReminder`` in the reminder_timing JSON.
DEFAULT_REMINDER_COUNT = 1
DEFAULT_HOURS_BETWEEN_REMINDERS = 24


def _int_or(value, default):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _bool_or(value, default):
    """Booleans the way the old restrictions blob was read (by truthiness), but
    with the string spellings an older client may send handled explicitly."""
    if isinstance(value, bool):
        return value
    if value is None:
        return bool(default)
    if isinstance(value, str):
        return value.strip().lower() in ("true", "1", "yes", "on")
    return bool(value)


def _hours_or(value, default, *, minimum):
    try:
        hours = float(value)
    except (TypeError, ValueError):
        return default
    return default if hours < minimum else hours


def _compose_timing(t, value, time_str):
    if t == "hours_before":
        return {"type": t, "value": value}
    if t == "none":
        # PAD-279 backfill of a timing the scheduler could never fire: still
        # fires nothing (`scheduler._fire_time_utc` schedules no job for it).
        return {"type": "none"}
    return {"type": t, "days": value, "time": time_str or "09:00"}


def _decompose_timing(data, default):
    """``(type, value, time)`` for the columns from a wire timing object; a
    shape the scheduler cannot fire (``scheduler._fire_time_utc``) becomes the
    default instead of a column that fires nothing."""
    if not isinstance(data, dict):
        data = default
    t = data.get("type")
    if t == "none":
        return "none", default.get("value", 24), None
    if t == "hours_before":
        return t, _int_or(data.get("value"), default.get("value", 24)), None
    if t in ("days_before", "days_before_at_time"):
        time_str = data.get("time")
        return t, _int_or(data.get("days"), 1), time_str if isinstance(time_str, str) else "09:00"
    return default["type"], default.get("value", 24), None


class NotificationConfig(db.Model, model.Model):
    __tablename__ = "notification_configs"
    __table_args__ = {"extend_existing": True}

    model_name = "NotificationConfig"

    id = Column(Integer, primary_key=True)
    coach_id = Column(
        Integer, ForeignKey("coaches.id", ondelete="CASCADE"), unique=True, nullable=False
    )
    auto_notify_enabled = Column(Boolean, default=False, nullable=False)
    # notifications.config rule 18 (PAD-917): which invitation engine runs this coach's classes,
    # 'old' or 'new', and when that last changed (naive UTC). Carried by PAD-916's migration.
    # PAD-944 (notifications.config rule 18): every coach is on the new engine; a row written without one is too.
    engine_version = Column(String(3), nullable=False, default="new", server_default="new")
    # Rule 18: `new` is never written without the instant; a row the code writes on `new` by default is
    # switched as it is written (PAD-944).
    engine_switched_at = Column(DateTime, nullable=True, default=_switched_now_when_new)
    # notifications.config rule 20 (PAD-917): the new engine's settings no client edits yet. Carried by
    # PAD-916's migration; PAD-917 maps them to EngineSettings.
    max_at_a_time = Column(Integer, nullable=True)
    timing_method = Column(String(16), nullable=False, default="fixed", server_default="fixed")
    between_rounds_minutes = Column(Integer, nullable=True)
    between_groups_minutes = Column(Integer, nullable=True)
    per_tier_timing = Column(JSON, nullable=True)
    auto_entry_before_attendance_request = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    waiting_list_side_choice = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    # "automatic" (default) or "semi_automatic" — only relevant when
    # auto_notify_enabled is true. In semi_automatic mode vacancies require
    # coach approval before invitations are sent.
    invitation_mode = Column(
        String(20), default="automatic", server_default="automatic", nullable=False
    )
    # PAD-279 (audit M21): every scalar setting is a typed column with a
    # database default — the value the old JSON getter returned for a missing
    # key — so nothing scalar is ever "defaulted" out of a NULL blob again
    # (the idiom behind PAD-122). The wire shape of GET|POST /notify/config is
    # unchanged: the ``restrictions`` / ``reminder_timing`` /
    # ``invitation_start_timing`` properties below compose the old dicts from
    # these columns and decompose them on write (notifications.config rule 12).

    # First reminder: {type: hours_before, value} or {type: days_before[_at_time], days, time}.
    reminder_type = Column(String(32), nullable=False, default="hours_before", server_default="hours_before")
    reminder_value = Column(Integer, nullable=False, default=48, server_default="48")
    reminder_time = Column(String(5), nullable=True)
    # Invitation window, same shape (notifications.invitations rule 11).
    invitation_start_type = Column(String(32), nullable=False, default="hours_before", server_default="hours_before")
    invitation_start_value = Column(Integer, nullable=False, default=24, server_default="24")
    invitation_start_time = Column(String(5), nullable=True)
    reminder_count = Column(Integer, nullable=False, default=1, server_default="1")
    hours_between_reminders = Column(Float, nullable=False, default=24.0, server_default="24")
    # PAD-404 (evaluations.reminders rules 1-3, notifications.config rule 13): the
    # EVALUATION reminder — how often the coach wants a "due" marker on a player —
    # NOT the class reminder above (`reminder_type` / `reminder_value`). Read and
    # written only by GET|PUT /api/app/evaluation_settings, never by /notify/config.
    # 'never' is the default so nothing changes for a coach who never sets it
    # (rule 7): `never` | `monthly` | `every_n_classes`; the value is N for the last.
    evaluation_reminder_type = Column(String(16), nullable=False, default="never", server_default="never")
    evaluation_reminder_value = Column(Integer, nullable=True)
    # PAD-423 (evaluations.scale rule 1): the coach's evaluation scale, 1 to this (5, 10, 20, 100).
    evaluation_scale_max = Column(Integer, nullable=False, default=5, server_default="5")
    # attendance.confirm: hours before class after which a cancellation is "late".
    cancellation_deadline_hours = Column(Float, nullable=False, default=24.0, server_default="24")
    # Restrictions (rule 6); the wire keys are unchanged, including
    # excludeUnpaidSubscription -> exclude_inactive_accounts (rule 7c, PAD-132).
    max_simultaneous_enabled = Column(Boolean, nullable=False, default=True, server_default=text("true"))
    max_simultaneous_value = Column(Integer, nullable=False, default=3, server_default="3")
    max_total_enabled = Column(Boolean, nullable=False, default=True, server_default=text("true"))
    max_total_value = Column(Integer, nullable=False, default=10, server_default="10")
    min_time_before_class_enabled = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    min_time_before_class_value = Column(Integer, nullable=False, default=30, server_default="30")
    max_invites_per_student_per_day_enabled = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    max_invites_per_student_per_day_value = Column(Integer, nullable=False, default=3, server_default="3")
    # PAD-523 / PAD-685 (notifications.config rule 6e): ON by default (owner decision 2026-10-20);
    # migration PAD-685 switched every existing row on. The coach can still switch it off.
    no_same_day_class_enabled = Column(Boolean, nullable=False, default=True, server_default=text("true"))
    quiet_hours_enabled = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    # PAD-451 (notifications.config rule 6a): the coach's window, "HH:00"/"HH:30", club-local.
    # NULL reads as the default 22:00 / 07:00.
    quiet_hours_start = Column(String(5), nullable=True)
    quiet_hours_end = Column(String(5), nullable=True)
    max_inactive_time_enabled = Column(Boolean, nullable=False, default=True, server_default=text("true"))
    max_inactive_time_value = Column(Integer, nullable=False, default=120, server_default="120")
    exclude_inactive_accounts = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    excluded_players_enabled = Column(Boolean, nullable=False, default=False, server_default=text("false"))

    # List-shaped settings stay JSON, stamped by schema_version (1 today).
    schema_version = Column(Integer, nullable=False, default=1, server_default="1")
    priority_criteria = Column(JSON, nullable=True)
    notification_groups = Column(JSON, nullable=True)
    message_templates = Column(JSON, nullable=True)
    invitation_groups = Column(JSON, nullable=True)
    tiebreakers = Column(JSON, nullable=True)
    excluded_player_ids = Column(JSON, nullable=False, default=list, server_default="[]")
    # PAD-128 — the coach's standard eligibility bar (eligibility.rules).
    #
    # DELIBERATELY has no DEFAULT_* constant and no defaulting getter. Every
    # other JSON column here follows `return self.X if self.X is not None else
    # DEFAULT_X`, and for this column that idiom IS the bug: NULL means "no bar
    # defined, everyone is eligible", and substituting a non-empty default
    # would turn an unset bar into a real filter. That is exactly how
    # `get_invitation_groups()` falling back to a non-empty
    # DEFAULT_INVITATION_GROUPS produced PAD-122 one layer down.
    #
    # NULL and [] both mean "no bar". They are stored distinctly only because
    # eligibility.cascade (PAD-129) needs [] to be a deliberate override at the
    # lesson/instance tiers; at the coach tier they are equivalent.
    eligibility_rules = Column(JSON, nullable=True)
    # PAD-130: the coach's standard "make empty spots for future classes visible
    # to eligible students" toggle. NULL/False = off (today's behaviour).
    open_spots_visible = Column(Boolean, nullable=True)
    # PAD-672 (rule 3a, owner Q3): accept eligible join requests at creation; off by default, never
    # with semi_automatic.
    auto_accept_join_requests = Column(Boolean, nullable=False, default=False, server_default=text("false"))

    coach = relationship("Coach")

    @property
    def name(self):
        return f"NotificationConfig for coach {self.coach_id}"

    def get_invitation_mode(self):
        return self.invitation_mode or "automatic"

    def get_priority_criteria(self):
        return self.priority_criteria if self.priority_criteria is not None else DEFAULT_PRIORITY_CRITERIA

    # -- restrictions -------------------------------------------------------

    _RESTRICTION_PAIRS = (
        ("maxSimultaneous", "max_simultaneous_enabled", "max_simultaneous_value"),
        ("maxTotal", "max_total_enabled", "max_total_value"),
        ("minTimeBeforeClass", "min_time_before_class_enabled", "min_time_before_class_value"),
        ("maxInvitesPerStudentPerDay", "max_invites_per_student_per_day_enabled",
         "max_invites_per_student_per_day_value"),
        ("maxInactiveTime", "max_inactive_time_enabled", "max_inactive_time_value"),
    )

    @staticmethod
    def _col(value, default):
        """A column read on an unsaved instance is None until flush; read the
        Python default so a fresh ``NotificationConfig()`` answers like a saved one."""
        return default if value is None else value

    def get_restrictions(self):
        """The ``restrictions`` object exactly as the JSON blob used to read after
        its merge over the defaults, composed from the typed columns."""
        out = {}
        for key, enabled_col, value_col in self._RESTRICTION_PAIRS:
            out[key] = {
                "enabled": bool(self._col(getattr(self, enabled_col),
                                          DEFAULT_RESTRICTIONS[key]["enabled"])),
                "value": self._col(getattr(self, value_col), DEFAULT_RESTRICTIONS[key]["value"]),
            }
        out["quietHours"] = {
            "enabled": bool(self._col(self.quiet_hours_enabled, False)),
            "start": self.quiet_hours_start or DEFAULT_RESTRICTIONS["quietHours"]["start"],
            "end": self.quiet_hours_end or DEFAULT_RESTRICTIONS["quietHours"]["end"],
        }
        out["excludedPlayers"] = {
            "enabled": bool(self._col(self.excluded_players_enabled, False)),
            "playerIds": list(self.excluded_player_ids or []),
        }
        out["excludeUnpaidSubscription"] = {
            "enabled": bool(self._col(self.exclude_inactive_accounts, False))
        }
        out["noSameDayClass"] = {"enabled": bool(self._col(self.no_same_day_class_enabled, True))}
        out["cancellationDeadlineHours"] = self.get_cancellation_deadline_hours()
        return out

    @property
    def restrictions(self):
        return self.get_restrictions()

    @restrictions.setter
    def restrictions(self, data):
        """Decompose a (possibly partial) ``restrictions`` dict into the columns.
        A key that is absent reads as its default, as the old merge did; ``None``
        resets everything."""
        data = data if isinstance(data, dict) else {}
        for key, enabled_col, value_col in self._RESTRICTION_PAIRS:
            sub = data.get(key)
            sub = sub if isinstance(sub, dict) else {}
            setattr(self, enabled_col, _bool_or(sub.get("enabled"), DEFAULT_RESTRICTIONS[key]["enabled"]))
            setattr(self, value_col, _int_or(sub.get("value"), DEFAULT_RESTRICTIONS[key]["value"]))
        # PAD-495 item 11 (rule 14): the clients bound maxInactiveTime to 15–1440 minutes; any other
        # caller is held to the same floor, so the timer never acts on a start still in progress.
        if self.max_inactive_time_value is not None and self.max_inactive_time_value < MIN_INACTIVE_MINUTES:
            self.max_inactive_time_value = MIN_INACTIVE_MINUTES
        quiet = data.get("quietHours")
        self.quiet_hours_enabled = _bool_or(quiet.get("enabled"), False) if isinstance(quiet, dict) else False
        # PAD-451 compat: a quietHours object without start/end (an app from before PAD-451) keeps
        # the stored bounds; update_config validated any bounds that are present.
        if isinstance(quiet, dict):
            if quiet.get("start"):
                self.quiet_hours_start = quiet["start"]
            if quiet.get("end"):
                self.quiet_hours_end = quiet["end"]
        # PAD-523 (rule 6e): a payload without the key (an app from before PAD-523 saving its
        # Settings) keeps the stored value, so an older client cannot switch it off by omission.
        same_day = data.get("noSameDayClass")
        if isinstance(same_day, dict) and "enabled" in same_day:
            self.no_same_day_class_enabled = _bool_or(same_day.get("enabled"), False)
        excl = data.get("excludeUnpaidSubscription")
        self.exclude_inactive_accounts = _bool_or(excl.get("enabled"), False) if isinstance(excl, dict) else False
        players = data.get("excludedPlayers")
        players = players if isinstance(players, dict) else {}
        self.excluded_players_enabled = _bool_or(players.get("enabled"), False)
        ids = players.get("playerIds")
        self.excluded_player_ids = [str(i) for i in ids if i is not None] if isinstance(ids, list) else []
        self.cancellation_deadline_hours = _hours_or(
            data.get("cancellationDeadlineHours"), DEFAULT_CANCELLATION_DEADLINE_HOURS, minimum=0
        )

    def get_cancellation_deadline_hours(self):
        """Hours before class start after which a cancellation is flagged late
        (default 24). On the wire: ``restrictions.cancellationDeadlineHours``."""
        return _hours_or(self.cancellation_deadline_hours, DEFAULT_CANCELLATION_DEADLINE_HOURS, minimum=0)

    def get_notification_groups(self):
        return self.notification_groups if self.notification_groups is not None else DEFAULT_NOTIFICATION_GROUPS

    def get_message_templates(self, locale=None):
        """Coach templates merged over the locale defaults, never blank (PAD-67).

        A stored key that is missing, ``null``, non-string or blank/whitespace-
        only does NOT override the default — otherwise the engine would render
        and deliver an empty message body. Customisations that carry actual text
        always win, and unknown extra keys are preserved as-is.
        """
        defaults = default_templates_for_locale(locale)
        stored = self.message_templates
        if not isinstance(stored, dict):
            return dict(defaults)
        merged = {**defaults, **stored}
        for key, default_text in defaults.items():
            if _is_blank_template(merged.get(key)):
                merged[key] = default_text
        for key, current in _RETIRED_DEFAULTS.items():
            merged[key] = current.get(merged[key], merged[key])
        for key, retired in _RETIRED_IN_ANY_LOCALE.items():
            if merged.get(key) in retired:
                merged[key] = defaults[key]
        return merged

    # -- timings --------------------------------------------------------------

    def get_reminder_timing(self):
        """The first reminder as ``{type, value}`` / ``{type, days, time}``."""
        return _compose_timing(
            self._col(self.reminder_type, "hours_before"),
            self._col(self.reminder_value, DEFAULT_REMINDER_TIMING["value"]),
            self.reminder_time,
        )

    def get_reminder_count(self):
        """Number of reminders to send each student (floor 1)."""
        return max(1, _int_or(self.reminder_count, DEFAULT_REMINDER_COUNT))

    def get_hours_between_reminders(self):
        """Hours to wait between consecutive reminders (must be > 0)."""
        hours = _hours_or(self.hours_between_reminders, DEFAULT_HOURS_BETWEEN_REMINDERS, minimum=0)
        return hours if hours > 0 else DEFAULT_HOURS_BETWEEN_REMINDERS

    def get_invitation_start_timing(self):
        """When invitations start, same shape as the reminder timing. One home
        only — the duplicate column and its precedence are gone (PAD-279)."""
        return _compose_timing(
            self._col(self.invitation_start_type, "hours_before"),
            self._col(self.invitation_start_value, DEFAULT_INVITATION_START_TIMING["value"]),
            self.invitation_start_time,
        )

    @property
    def reminder_timing(self):
        """The nested wire object the reminders form reads and writes."""
        return {
            "firstReminder": self.get_reminder_timing(),
            "reminderCount": self.get_reminder_count(),
            "hoursBetweenReminders": self.get_hours_between_reminders(),
            "invitationStart": self.get_invitation_start_timing(),
        }

    @reminder_timing.setter
    def reminder_timing(self, data):
        """Nested ``{firstReminder, reminderCount, hoursBetweenReminders,
        invitationStart}`` sets whatever keys it carries; a flat ``{type, …}``
        sets the first reminder only; ``None`` resets all four."""
        if data is None:
            self._set_timing("reminder", DEFAULT_REMINDER_TIMING)
            self.reminder_count = DEFAULT_REMINDER_COUNT
            self.hours_between_reminders = float(DEFAULT_HOURS_BETWEEN_REMINDERS)
            self._set_timing("invitation_start", DEFAULT_INVITATION_START_TIMING)
            return
        if not isinstance(data, dict):
            return
        # The count, spacing and invitation-start keys are read whatever the
        # shape: the old getters read them off the stored dict, nested or flat
        # (the reminders form and the reminder-flow E2E POST the flat shape
        # with reminderCount — batch-4 regression US-REM-08, PAD-49).
        if "reminderCount" in data:
            self.reminder_count = max(1, _int_or(data.get("reminderCount"), DEFAULT_REMINDER_COUNT))
        if "hoursBetweenReminders" in data:
            hours = _hours_or(data.get("hoursBetweenReminders"), DEFAULT_HOURS_BETWEEN_REMINDERS, minimum=0)
            self.hours_between_reminders = hours if hours > 0 else float(DEFAULT_HOURS_BETWEEN_REMINDERS)
        if "invitationStart" in data:
            self._set_timing("invitation_start", data.get("invitationStart"))
        if "firstReminder" in data:
            self._set_timing("reminder", data.get("firstReminder"))
        elif "type" in data:
            self._set_timing("reminder", data)

    @property
    def invitation_start_timing(self):
        return self.get_invitation_start_timing()

    @invitation_start_timing.setter
    def invitation_start_timing(self, data):
        self._set_timing("invitation_start", data if data is not None else DEFAULT_INVITATION_START_TIMING)

    def _set_timing(self, prefix, data):
        default = DEFAULT_REMINDER_TIMING if prefix == "reminder" else DEFAULT_INVITATION_START_TIMING
        t, value, time_str = _decompose_timing(data, default)
        setattr(self, f"{prefix}_type", t)
        setattr(self, f"{prefix}_value", value)
        setattr(self, f"{prefix}_time", time_str)

    def get_invitation_groups(self):
        """The coach's ordered invitation groups. ``None`` (never configured)
        AND ``[]`` both mean the built-in three: before PAD-279 an empty list
        fell through to the legacy ``rounds``, whose defaults were these same
        three waves, so this keeps every coach's invitations as they were
        (notifications.config rule 12). The web client also initialises the
        defaults when the engine is switched on with no groups."""
        groups = self.invitation_groups
        if not isinstance(groups, list) or not groups:
            return DEFAULT_INVITATION_GROUPS
        return groups

    def get_tiebreakers(self):
        return self.tiebreakers if self.tiebreakers is not None else DEFAULT_TIEBREAKERS

    # -- the new engine's own settings (notifications.config rule 20, PAD-917) -----------------

    def get_engine_settings(self):
        """The wire ``engine`` object. Nulls stay null: M null is the engine's default, a minutes
        value null falls back to ``maxInactiveTime`` (rule 19). The old engine reads none of it."""
        return {
            "maxAtATime": self.max_at_a_time,
            "timing": {
                "method": self._col(self.timing_method, "fixed"),
                "betweenRoundsMinutes": self.between_rounds_minutes,
                "betweenGroupsMinutes": self.between_groups_minutes,
                "perTier": list(self.per_tier_timing or []),
            },
            "autoEntryBeforeAttendanceRequest": bool(self._col(self.auto_entry_before_attendance_request, False)),
            "waitingListSideChoice": bool(self._col(self.waiting_list_side_choice, False)),
        }

    def set_engine_settings(self, data):
        """Write the keys present in a validated ``engine`` object (``notification_service`` checks it)."""
        if "maxAtATime" in data:
            self.max_at_a_time = data["maxAtATime"]
        timing = data.get("timing") or {}
        if "method" in timing:
            self.timing_method = timing["method"]
            if timing["method"] != "per_tier" and "perTier" not in timing:
                self.per_tier_timing = None      # the clients drop perTier with any other method (rule 20)
        if "betweenRoundsMinutes" in timing:
            self.between_rounds_minutes = timing["betweenRoundsMinutes"]
        if "betweenGroupsMinutes" in timing:
            self.between_groups_minutes = timing["betweenGroupsMinutes"]
        if "perTier" in timing:
            self.per_tier_timing = list(timing["perTier"] or []) or None
        if "autoEntryBeforeAttendanceRequest" in data:
            self.auto_entry_before_attendance_request = bool(data["autoEntryBeforeAttendanceRequest"])
        if "waitingListSideChoice" in data:
            self.waiting_list_side_choice = bool(data["waitingListSideChoice"])

    def get_eligibility_rules(self):
        """The coach's standard eligibility bar, or ``None`` when unset (PAD-128).

        Returns the stored value verbatim — there is **no** default to fall back
        to. ``None`` (never configured) and ``[]`` (explicitly cleared) are both
        "no bar", and callers must read either as "everyone is eligible" rather
        than as a filter that excludes everybody.

        Anything that is not a list is treated as unset: a malformed column
        must not be able to lock a coach's whole roster out of their classes.
        """
        rules = self.eligibility_rules
        if not isinstance(rules, list):
            return None
        return rules

    @classmethod
    def get_create_form(cls):
        from padel_app.tools.input_tools import Block, Field, Form
        form = Form()
        form.add_block(Block("info_block", fields=[
            Field(instance_id=cls.id, model=cls.model_name, name="coach", label="Coach", type="ManyToOne", related_model="Coach"),
        ]))
        return form
