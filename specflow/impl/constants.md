---
constants:
  PUSH_REFUSAL_RESEND_DAYS: 3
  DECLINE_SOURCE_AVAILABILITY_BLOCK: "availability_block"
  CANCEL_FAR_DAYS: 7
---

# impl constants

Facts the specs of more than one area must agree on.

- `PUSH_REFUSAL_RESEND_DAYS`: how long a client waits before it reports a still-refused notification
  permission again (`admin.engine-health` rule 8e, `messaging.push-notifications` rule 18,
  `auth.push-subscription` rule 13). It is shorter than `MESSAGE_RECIPIENT_WINDOW_DAYS`
  (`specflow/impl/admin/constants.md`), the window the page counts refusals over, so a student who
  opens the app at least once in the window stays in the count; one who does not open it leaves it.
- `DECLINE_SOURCE_AVAILABILITY_BLOCK`: the value of `presences.decline_source` (served as
  `declineSource`) for a decline made by saving an availability block over a class the student is in
  (`calendar.student-blockers` rules 19, 22–23, `attendance.confirm` rule 30). The backend writes it; web and iOS read it to choose the coach's detail line. Any other
  decline leaves the field null.
- `CANCEL_FAR_DAYS`: a student's "Não vou" on a class this many club-local calendar days away or more asks
  first, naming the class's day (`attendance.confirm` rule 33, PAD-963); the student home's hero names the
  date for the same reason (`dashboard.blocks` rule 12f).
