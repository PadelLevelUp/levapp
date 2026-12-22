---
constants:
  ENGINE_RUN_EVERY: "1 minute"
  ENGINE_FULL_RUN_EVERY: "15 minutes"
  ENGINE_T_FLOOR: "1 minute"
  SIDE_QUOTA: "ceil(capacity / 2)"
  LOWER_TIER_PER_SPOT: 1
  METHOD_B_PART: "3 × (n − 1) − i parts for tier i (0-based) of n tiers with candidates; n = 1 takes the whole useful time"
  KIND_SORRY: "sorry"
  KIND_ADDED: "added"
  KIND_SIDE_MOVED: "side_moved"
  KIND_WAITING_LIST_INVITE: "waiting_list_invite"
  KIND_INVITE: "invite"
  COACH_ALERT: "coach_alert"
  ALERT_NO_CANDIDATE: "no_candidate"
  NO_REMINDER_AFTER_INVITATION_WITHIN: "24 hours"
  RETURN_CONFIRMS_WITHIN: "24 hours"
---

# notifications constants

Facts used by more than one surface of the redesigned invitation engine (PAD-899) and its scenario
suite.

- `ENGINE_RUN_EVERY`: the background planning run's period (plan §6).
- `ENGINE_FULL_RUN_EVERY`: the longest a session that rule 26 skips goes without a full run; staggered by
  session id (engine-store rule 26, PAD-945 part 2). A bound for out-of-app writes only.
- `ENGINE_T_FLOOR`: the smallest value a timing setting may take (`between_rounds`, `between_groups`,
  ruling D-E6). Today's floor is 15 minutes (`MIN_INACTIVE_MINUTES`,
  `backend/padel_app/models/notification_config.py:382`).
- `SIDE_QUOTA`: side's quota per value (D19), the half rounded up (odd capacities, the owner 10 Dec 2026). Not a setting.
- `LOWER_TIER_PER_SPOT`: what a tier that is not the type's ideal tier sends per covered spot (D17).
- `METHOD_B_PART`: Method B's split (coordinator ruling, 2026-11-11). At each send, the tier at rank r
  among the n tiers taking part gets parts[r] over sum(parts[r:]) of the useful time left (engine-settings
  rule 2), which with no tier dropping out is its part over the sum of the parts; 4 tiers 9:8:7:6, 3 tiers 6:5:4, 2 tiers 3:2, 5
  tiers 12:11:10:9:8 — the last tier always gets two thirds of the first. One tier gets all of it.
- `KIND_SORRY`: the engine's message kind for plan §7's "sorry, plus the offer to join the waiting
  list" (`invitation_engine/effects.py` `MessageKind`). The scenario format logs it as `aviso` (H's
  convention 1); `adapters/new.py` maps `sorry` to `aviso`.
- `KIND_ADDED`: the notice to a student placed by automatic entry.
- `KIND_SIDE_MOVED`: the notice to a regular moved to the other side at `last_invite_at`, only a student who plays both sides (the owner's decisions 12-13, 2026-11-12).
- `KIND_WAITING_LIST_INVITE`: the engine's kind for an invitation sent from a waiting list (group 0a
  or 0b). It is today's template key of the same meaning (`DEFAULT_MESSAGE_TEMPLATES["waiting_list_invite"]`,
  `backend/padel_app/models/notification_config.py:57`). Renamed from the engine's `waiting_list_offer`
  (PAD-913, swap decision 8): today's `waiting_list_offer` is "spot taken, join the list?", which is
  the engine's `KIND_SORRY`.
- `KIND_INVITE`: the engine's kind for the message of a row a coach's invitation by hand reopened
  (`notifications.engine-answers` rule 15). It is today's template key of the same meaning
  (`DEFAULT_MESSAGE_TEMPLATES["invite"]`, the ordinary invitation), so a coach's own text carries over.
- `COACH_ALERT`: §6 step 4's coach alert; the engine's `CoachAlert` effect, the scenario expectation
  `coach_alert: true` (validator on PAD-900).
- `ALERT_NO_CANDIDATE`: the coach alert's reason code when a spot type has no candidate in any tier
  (`invitation_engine/constants.py`; engine-planning rule 11). The wording is the app's.
- `NO_REMINDER_AFTER_INVITATION_WITHIN`: a student going by an invitation last sent less than this before
  the class's real start is not sent the scheduled attendance request (engine-timeline rule 9; the owner,
  PAD-964, 7 Dec 2026).
- `RETURN_CONFIRMS_WITHIN`: a return ("Afinal vou", a block's give-back on the coach's Yes) less than this before the class's real
  start is confirmed at once; at or above it, it waits for the reminder unless the reminder has gone out or none
  will come (engine-store rule 27; the owner, PAD-975, 17 Dec 2026).
