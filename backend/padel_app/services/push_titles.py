"""Fixed titles of automatic pushes (PAD-940)."""


#: PAD-940 (messaging.push-notifications rule 14a): the fixed titles of the automatic pushes to a coach,
#: by the coach's locale (``_resolve_locale``), which is the recipient's language.
COACH_PUSH_TITLES = {
    "no_candidate": {"pt": "Ninguém para convidar", "en": "Nobody left to invite"},
    "replacement_approval": {"pt": "Aprovação de substituição pendente", "en": "Replacement approval needed"},
}


def coach_push_title(kind: str, locale: str) -> str:
    titles = COACH_PUSH_TITLES[kind]
    return titles.get(locale, titles["pt"])
