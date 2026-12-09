---
constants:
  WHATSAPP_UNANSWERED_ASK_HOURS: 3
  WHATSAPP_UNANSWERED_TEXT_HOURS: 24
  WHATSAPP_DEFAULT_COUNTRY_CODE: "351"
---

# messaging constants

Facts more than one surface of messaging must agree on.

- `WHATSAPP_UNANSWERED_ASK_HOURS`: how long a message that asks the student something (an attendance
  request, an invitation, a waiting-list offer) stays without an answer before the coach is offered to
  send it by WhatsApp (`messaging.whatsapp-handoff` rule 3). Web and iOS read it from one shared function.
- `WHATSAPP_UNANSWERED_TEXT_HOURS`: the same for a message the coach wrote, where "answered" is a later
  message from the student (`messaging.whatsapp-handoff` rule 3).
- `WHATSAPP_DEFAULT_COUNTRY_CODE`: the country code put in front of a phone number written without one
  (`messaging.whatsapp-handoff` rule 5). Portugal; every club on the platform today is Portuguese.
