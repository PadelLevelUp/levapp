---
constants:
  WHATSAPP_UNANSWERED_ASK_HOURS: 3
  WHATSAPP_UNANSWERED_TEXT_HOURS: 24
  WHATSAPP_DEFAULT_COUNTRY_CODE: "351"
  PHONE_COUNTRY_CODES: ["351", "34", "33", "44", "353", "49", "39", "31", "32", "41", "352", "55", "244", "258", "238", "1"]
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
- `PHONE_COUNTRY_CODES`: the country codes a coach can choose for a student's phone number, in the order
  the list shows them (`messaging.whatsapp-handoff` rule 5): Portugal, Spain, France, United Kingdom,
  Ireland, Germany, Italy, Netherlands, Belgium, Switzerland, Luxembourg, Brazil, Angola, Mozambique, Cape
  Verde, United States. A short list by the lead's decision of 10 Dec 2026 (open question in the spec);
  adding a country is one entry here.
