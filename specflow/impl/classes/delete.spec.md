---
id: classes.delete
status: implementing
depends_on: [classes.create]
serves: [P-CLASSES-2]
governed_by: []
---

# classes.delete


### Intent
Delete a class or specific occurrence. Supports deleting single or future occurrences.

### Rules
1. `DELETE /api/app/class/{lesson_id}` deletes the lesson and all instances (CASCADE)
2. `DELETE /api/app/lesson_instance/{instance_id}` deletes a single instance
3. Scope: `single` (cancel one occurrence — an exclusion on the lesson, `classes.recurrence` rule 7, once PAD-275's column exists; the PAD-65 split until then) or `future` (end series)
4. *(Retired by PAD-944 wave 2b, `notifications.config` rule 18: no old-engine job is armed, moved or cancelled any more.)* Deleting cancels associated scheduler jobs
5. A one-off class has exactly one occurrence, so "delete this class" and "delete this
   occurrence" are the same act. Removing a materialised `LessonInstance` whose parent has no
   `recurrence_rule` removes the parent `Lesson` with it (instance, presences and both reminder
   jobs — the instance's and the lesson-occurrence's); the response is `deleted` (PAD-335, B-096)
6. Removing a materialised `LessonInstance` of a recurring class removes only that occurrence
   (instance and presences) and excludes its date from the series (rule 3); the response is
   `single_removed`. The scope dialog says which of the two the coach is doing
7. A removal is whole or nothing: after a 2xx no calendar fetch shows the removed occurrence in
   any state. Whichever way the client names the occurrence: `model=Lesson, scope=single` on a
   date that already has a materialised instance deletes that instance (and its jobs) before
   excluding the date, and `scope=future` on a one-off — which has no future beyond itself — is
   the whole-class delete (`deleted`), never a truncation of a recurrence the class does not
   have (review round, 2026-09-16). Confirmed attendance is never lost without the coach being told: when attendance
   has been marked, the confirmation dialog says it is removed with the class. Attendance counts as
   marked only once the coach validated a row (`hasRecordedAttendance`, PAD-335): an enrolment-only
   row or a student's own answer does not count
8. **Cancelling an occurrence tells each enrolled student (PAD-75).** Every student enrolled on the
   removed occurrence gets one message in their chat with the coach, sent as the coach and written
   in the coach's language. An occurrence with nobody enrolled sends nothing.
9. **A cancellation can carry the coach's reason (PAD-840, phase 1).** Every removal of rules 5–7 (a
   one-off, one occurrence of a recurring class, or "this and all future") takes an optional
   `reason` and a `sendReason` flag in `POST /api/app/remove_class`. The reason is free text, trimmed,
   at most **200 characters** (the lead's pick, reversible: Q4); a longer one is refused with 400 and nothing is
   removed or sent. `sendReason` defaults to true when the trimmed reason is not empty and is ignored
   when it is empty. A removal of several occurrences at once ("this and all future") shares one
   reason. A client that sends none of these fields gets today's behaviour exactly (rule 8, no reason).
10. **The message names the reason only when it is sent (PAD-840).** Rule 8's message is the
   `class_cancelled` template; its reason sentence (`notifications.message-templates` rule 25) is
   filled with the reason when `sendReason` is true and the reason is not empty, and disappears whole
   otherwise. The message is sent either way (rule 8): the checkbox decides whether the reason is in
   it, never whether the students are told. Each message's metadata carries `cancelReason` (the
   reason, or null when it was not sent).
11. **Where the reason is kept (PAD-840; a decision, see Open questions).** A cancellation removes the
   occurrence's row (rules 5–6), and a one-off or a whole-class delete removes the class, so the reason
   cannot live on the occurrence. It is kept on the class: `lessons.cancellation_reasons`, a new nullable
   JSON column, a list of `{date, scope, reason, sentToStudents, at}` entries, one per removal that had a
   non-empty reason (`date` is the date the coach removed, as the calendar showed it; `sentToStudents` is
   true only when the reason was sent and somebody was enrolled to get it), written in the removal's transaction (rule 7) whenever the `Lesson` row survives:
   one occurrence of a recurring class (`single`) and "this and all future" (`future`, keyed by its
   first removed date). A removal that deletes the `Lesson` itself (a one-off, rule 5; the whole class,
   rule 1) keeps no reason row: the students' messages (rule 10's metadata) are its only record.
   The class detail reads it back (rule 14).
12. **The cancel dialogs ask for the reason and show the message (PAD-840, phase 1; web and iOS
   together).** The confirmation that removes a class or occurrence — web `ClassScopeDialog` in
   delete mode and the one-off `AlertDialog` in `ClassDetailSheet`; iOS's delete `AlertDialog` in
   `app/class/[id].tsx` — gains, above its buttons:
   - a "Motivo" / "Reason" text field (optional, multi-line, a live `n/200` counter, input stopped at
     200), `cancel-reason-input`;
   - a checkbox "Enviar o motivo aos alunos" / "Send the reason to the students",
     `cancel-reason-send`, disabled while the field is empty, and ticked as soon as a reason is
     written (owner, 25 Nov 2026); the coach may untick it;
   - a read-only preview of the message, `cancel-reason-preview`: the server renders it
     (`POST /api/app/class_cancellation_preview` with the dialog's event, reason and
     `sendReason`; the scope is not chosen yet and changes neither the text nor who gets it; the same rendering as the real send, rules 8 and 10; it answers
     `{text, recipients, template}`, the text, how many students would be told, and the coach's `class_cancelled` text with its placeholders (rule 13), to the class's own coach
     only) for the first enrolled student by name, or with the name "Aluno" / "Student" when nobody is enrolled. The preview follows
     the field and the checkbox as the coach types (debounced, at most one request in flight). When
     nobody would be told, the dialog says so ("Nenhum aluno será avisado." / "No student will be
     told.") in place of the preview and the checkbox.
   The confirm buttons send the field and the checkbox with the scope the coach picks. iOS's dialog
   holds a text field, so it is the shared dialog, which sits above the keyboard
   (`mobile.android-runtime` rule 15, PAD-838), and its fields scroll so its buttons stay above it too.
   That dialog's title and description always scroll with the fields in one body (`class-delete-body`),
   so with the keyboard up the space left above it goes to the fields, the message and its preview; the
   buttons stay pinned under the body; and a "Ocultar teclado" / "Hide keyboard" control
   (`class-delete-hide-keyboard`), shown only while the keyboard is up, puts it away without leaving the
   dialog. A tap on that control never reaches the dialog's close X. On the smallest phones (320x568) the
   pinned buttons leave the body only a few lines with the keyboard up: there the coach puts the keyboard
   away first, and the buttons stay pinned (PAD-948; build 39: with the header outside the scroll the
   message showed as a sliver and nothing in the dialog dismissed the keyboard).
   The preview is asked for about a third of a second after the last change. A removal with no reason
   written sends neither reason field (rule 9), and `messageOverride` only when the coach edited the message (rule 13).
14. **The class detail lists its cancellations (PAD-840, phase 1; web and iOS together).** The reasons
   rule 11 keeps are read back by `GET /api/app/class/<lesson_id>/cancellations`: the class's
   `cancellation_reasons`, newest removed date first, each as `{date, scope, reason, sentToStudents}`;
   only the class's own coach may read it (403 otherwise, as `classes.edit`'s ownership), and a class with
   none answers an empty list. The class detail's payload names the class by `lessonId`, however it was
   opened. On the detail of a recurring class (web `ClassDetailSheet`, iOS
   `app/class/[id].tsx`), the coach sees a section "Aulas canceladas" / "Cancelled classes"
   (`class-cancellations`) when the list is not empty, with one row per entry (`class-cancellation-row`):
   the date as the detail writes dates, "e as seguintes" / "and the following ones" after it for a `future`
   entry, the reason as written, and "Enviado aos alunos" / "Sent to the students" or "Não enviado aos
   alunos" / "Not sent to the students". Students never see the section. A deleted one-off or whole class
   has no detail, so nothing shows its reason (rule 11; Open questions).
13. **Phase 2: the coach may edit this one message (PAD-840, phase 2; web and iOS together).** The dialog shows the template's text (the preview route's `template`) as an editable message for this cancellation only, with the rendered preview of rule 12 under it following the edit: the
   placeholders in it (`{name}` and the class ones, `notifications.message-templates` rule 3a, and
   `{reason}`) show as protected tokens that cannot be partly edited or typed over, only removed whole
   or left; a "Repor mensagem original" / "Restore original message" button puts back the template's
   text. The edited text goes in `POST /api/app/remove_class` (and the preview route) as `messageOverride`, at most **1000 characters**
   (a longer one is refused with 400 and nothing is removed or sent), is rendered per
   student exactly as a template (rules 5–9 of `notifications.message-templates` hold, a blank override
   falls back to the template, and so does one that renders to nothing, which falls back to the coach's own template and only then the built-in default; an editor the coach emptied sends no override, and the preview under it shows the template that will go; a message over the limit disables the confirm buttons, as the reason field does, and may always be shortened), and is never saved into the coach's templates. A server without this rule ignores the field and sends the template; a client whose preview answer has no `template` shows no editor.

### Acceptance Criteria

#### CLASSES-DELETE-1: Delete a materialised one-off
- **Given** a one-off class with two participants whose attendance the coach confirmed (which
  materialised its `LessonInstance`) and a calendar refetch since
- **When** the coach deletes the class (`remove_class` with `model=LessonInstance`)
- **Then** the response is 200 `deleted`, the `Lesson` and the instance are gone (the cancelling of
  both reminder jobs is retired with them by PAD-944 wave 2b)
- **And** the next `GET /api/app/calendar` for that week does not contain the class

#### CLASSES-DELETE-2: Deleting a materialised occurrence through the Lesson path removes it too
- **Given** a weekly class whose second occurrence was materialised by confirming attendance, and a sheet that still names it `model=Lesson`
- **When** the coach deletes it with scope `single`
- **Then** the response is 200 `single_removed`, the instance and its register are gone, the date is excluded, and the next calendar fetch shows the first and third occurrences and not the second

#### CLASSES-DELETE-3: A one-off has no future scope
- **Given** a one-off class, with or without a materialised instance
- **When** a stale client sends `remove_class` with scope `future` for the Lesson or the instance
- **Then** the response is 200 `deleted`, the Lesson (and instance) are gone, and the next calendar fetch does not contain the class

#### CLASSES-DELETE-4: Delete dialog names marked attendance
- **Given** a class whose attendance has been marked
- **When** the coach opens Delete class
- **Then** the confirmation says the marked attendance is removed with the class

#### CLASSES-DELETE-5: Delete single occurrence
- **Given** a recurring class with instances on April 13, 20, 27
- **When** coach deletes the April 20 instance with scope `single`
- **Then** only the April 20 instance is removed
- **And** April 13 and 27 remain

#### CLASSES-DELETE-6: A removal that fails part-way removes nothing (rules 5, 7)
- **Given** a one-off class with a materialised occurrence and one validated presence
- **When** its removal fails after the occurrence was deleted and before the class was
- **Then** the occurrence, its presence and the class are all still there, and the calendar still shows the class with its confirmed count
test: `backend/padel_app/tests/test_pad335_delete_materialised_one_off.py` › `test_a_failure_after_the_instance_delete_leaves_everything_in_place`

#### CLASSES-DELETE-7: Cancelling a class tells each enrolled student in their chat with the coach (rule 8)
- **Given** a class two days ahead with two enrolled students
- **When** the coach removes that occurrence
- **Then** each student gets one cancellation message from the coach, in their own conversation with the coach
- **And** a Portuguese-speaking coach's message says the class was "cancelada"
- **And** with nobody enrolled no message is sent
test: `backend/padel_app/tests/test_notification_class_cancellation.py` › `test_cancel_class_notifies_every_enrolled_student` (+2 more)

#### CLASSES-DELETE-8: Deleting takes the occurrences with it in the database, cancels their jobs and keeps the past (rules 1, 4)
- **Given** a class with a past occurrence that has attendance, and three future ones
- **When** its future occurrences are deleted
- **Then** the three are gone in one statement, each one's scheduler job is cancelled, and the past occurrence and its attendance stay
- **And** deleting the class itself removes every occurrence and presence through the database's cascade, without loading them one by one
test: `backend/padel_app/tests/test_pad274_deletes.py` › `test_deleting_a_lesson_does_not_load_every_child` (+1 more)

#### CLASSES-DELETE-9: Attendance counts as marked only once a row is validated (rule 7, PAD-335)
- **Given** a class with no presences, with enrolment-only rows, or with a student's own `confirmed` answer and no validated row
- **When** the client asks whether the class has recorded attendance
- **Then** the answer is false
- **And** it is true once any row is validated, present or absent

#### CLASSES-DELETE-10: A reason the coach chose to send is in each student's message (rules 9, 10, PAD-840)
- **Given** a weekly class with two enrolled students, a Portuguese-speaking coach
- **When** the coach removes one occurrence with the reason "Chuva forte" and `sendReason` true
- **Then** each student gets one message that holds "Motivo indicado pelo professor: Chuva forte."
- **And** its metadata carries `cancelReason: "Chuva forte"`
test: `backend/padel_app/tests/test_pad840_cancel_reason.py` › `test_a_sent_reason_is_in_every_message`

#### CLASSES-DELETE-11: A reason not sent, or no reason, leaves no trace of the sentence (rules 9, 10)
- **Given** the same class
- **When** the coach removes it with "Chuva forte" and `sendReason` false, then (another occurrence) with a blank reason, then with no reason fields at all
- **Then** every student still gets the cancellation message, and none holds "Motivo", "Reason" or an empty "…: ." slot
- **And** the third message is exactly today's text for that class
test: `backend/padel_app/tests/test_pad840_cancel_reason.py` › `test_an_unsent_or_empty_reason_leaves_no_sentence` (+1 more)

#### CLASSES-DELETE-12: A reason over 200 characters is refused and nothing happens (rule 9)
- **Given** a class with an enrolled student
- **When** the coach removes it with a 201-character reason
- **Then** the answer is 400, the occurrence is still there and no message is sent
- **And** 200 characters are accepted
test: `backend/padel_app/tests/test_pad840_cancel_reason.py` › `test_a_reason_over_the_limit_is_refused_whole`

#### CLASSES-DELETE-13: "This and all future" shares one reason (rules 9, 11)
- **Given** a weekly class with three future occurrences and two students on its roster
- **When** the coach removes "this and all future" with the reason "Fim da época"
- **Then** each student's cancellation message holds that one reason
- **And** the class's `cancellation_reasons` holds one entry with scope `future`, the first removed date and `sentToStudents: true`
test: `backend/padel_app/tests/test_pad840_cancel_reason.py` › `test_this_and_all_future_shares_one_reason`

#### CLASSES-DELETE-14: The reason is kept on the class when the class survives, and only then (rule 11)
- **Given** a weekly class and a one-off class, each with a student
- **When** the coach removes one occurrence of the weekly class with a reason not sent, and the one-off with a reason
- **Then** the weekly class's `cancellation_reasons` holds `{date, scope: "single", reason, sentToStudents: false}`
- **And** the one-off is gone with no reason row anywhere, and its student's message metadata holds the reason
- **And** a removal that fails part-way (CLASSES-DELETE-6) writes no entry
test: `backend/padel_app/tests/test_pad840_cancel_reason.py` › `test_the_reason_is_kept_where_the_class_survives` (+1 more)

#### CLASSES-DELETE-15: The preview is the message the first student will get (rule 12)
- **Given** a class with students "Bruno" and "Ana", and one with nobody enrolled
- **When** the preview is asked for with a reason and `sendReason` true, then false
- **Then** it is the text Ana's message would have, with the reason sentence, then without it
- **And** for the empty class it says nobody will be told, and names "Aluno" in a preview with the coach in `pt`
test: `backend/padel_app/tests/test_pad840_cancel_reason.py` › `test_the_preview_renders_the_first_students_message` (+1 more)

#### CLASSES-DELETE-16: Web's cancel dialogs take a reason and show the message (rule 12)
- **Given** the web class sheet of a weekly class and of a one-off, each with students
- **When** the coach opens "Apagar" and types a reason
- **Then** the counter follows the text up to 200 and stops input there, the checkbox becomes enabled and ticked, and the preview shows the reason sentence
- **And** unticking it drops the sentence from the preview, and the chosen scope sends `reason` and `sendReason` as shown
test: `frontend/apps/web/src/components/calendar/ClassCancelReason.test.tsx` › `[CLASSES-DELETE-16] the dialog sends the reason it previews` (+1 more)

#### CLASSES-DELETE-17: iOS's cancel dialog takes a reason and shows the message (rule 12)
- **Given** the iOS class screen of a weekly class with students
- **When** the coach taps delete and types a reason
- **Then** the counter, the checkbox and the preview behave as on web, and "Only this class" sends `reason` and `sendReason` as shown
test: `frontend/apps/mobile/src/features/calendar/cancel-reason.test.tsx` › `[CLASSES-DELETE-17] the dialog sends the reason it previews`

#### CLASSES-DELETE-18: Phase 2: an edited message goes to this cancellation only (rule 13)
- **Given** a coach who edits the preview, keeping `{name}` and the reason token
- **When** they confirm the removal
- **Then** each student gets the edited text with their own name, and the coach's `class_cancelled` template is unchanged
- **And** "Repor mensagem original" before confirming restores the template's text, and a protected token can be removed only whole

#### CLASSES-DELETE-19: The class's cancellations are read back for its own coach only (rule 14)
- **Given** a weekly class with two cancellations kept (24/11 `single`, reason sent; 01/12 `future`, reason not sent), and another class with none
- **When** its coach reads `GET /api/app/class/<id>/cancellations`, then another coach, then the class with none
- **Then** the coach gets both entries, 01/12 first, each with its scope, reason and `sentToStudents`
- **And** the other coach gets 403, and the class with none gives an empty list
test: `backend/padel_app/tests/test_pad840_cancel_reason.py` › `test_the_cancellations_are_read_back_for_the_coach_only` (+1 more)

#### CLASSES-DELETE-20: Web's class detail lists the cancellations with date and reason (rule 14)
- **Given** the coach opens the web detail of that weekly class, and of a class with no cancellations
- **When** the section loads
- **Then** "Aulas canceladas" lists 01/12 "e as seguintes" with its reason and "Não enviado aos alunos", then 24/11 with its reason and "Enviado aos alunos"
- **And** the class with none shows no section
test: `frontend/apps/web/src/components/calendar/ClassCancellationsSection.test.tsx` › `[CLASSES-DELETE-20] the detail lists each cancellation with its date, reason and whether it was sent`

#### CLASSES-DELETE-21: iOS's class detail lists the cancellations with date and reason (rule 14)
- **Given** the coach opens the iOS class screen of the same weekly class, and of a class with no cancellations
- **When** the section loads
- **Then** it lists the same two rows, in the same order, with the same words as web
- **And** the class with none shows no section
test: `frontend/apps/mobile/src/features/calendar/class-cancellations-section.test.tsx` › `[CLASSES-DELETE-21] the screen lists each cancellation with its date, reason and whether it was sent`

#### CLASSES-DELETE-22: iOS's cancel dialog stays usable with the keyboard up (rule 12)
- **Given** the iOS delete dialog of a class with students (one-off, and recurring with both scope buttons), and the keyboard up after typing a reason
- **When** the coach scrolls the dialog's body
- **Then** the title, the reason, the message editor and the preview scroll in one body (`class-delete-body`) above the pinned buttons, so the preview can be read and a segment of the message tapped and edited
- **And** "Ocultar teclado" (`class-delete-hide-keyboard`) shows only while the keyboard is up and puts it away, the dialog staying open with what was typed
- **And** Cancelar and the delete buttons stay on screen throughout
- **And** a tap anywhere on "Ocultar teclado", its right-hand end included, puts the keyboard away and never closes the dialog
- **And** on a 320x568 phone, where the pinned buttons leave the body only a few lines with the keyboard up, "Ocultar teclado" is still on screen and gives the body back its full height
test: `frontend/apps/mobile/src/features/calendar/cancel-reason.test.tsx` › `[CLASSES-DELETE-22]` (3 cases); layout seen on the simulator (iPhone 17 Pro, one-off and recurring), the 320x568 clause not seen on a device

#### CLASSES-DELETE-23: iOS's "Ocultar teclado" never covers the dialog's body (rule 12, PAD-971)
- **Given** the iOS delete dialog (one-off, and recurring) with the keyboard up
- **When** the coach scrolls its body (`class-delete-body`) to any position
- **Then** "Ocultar teclado" (`class-delete-hide-keyboard`) sits in its own row above the body, outside it, so no row of the body (the message's header with "Repor mensagem original", the editor, the preview) ever passes under it
- **And** that row is there only while the keyboard is up, and the control keeps CLASSES-DELETE-22's clauses (on screen, puts the keyboard away keeping what was typed, never reaches the close X)
test: `frontend/apps/mobile/src/features/calendar/cancel-reason.test.tsx` › `[CLASSES-DELETE-23] Ocultar teclado sits in its own row above the body, never over it`; layout seen on the simulator (iPhone 17 Pro, one-off and recurring), not on a 320x568 phone

#### CLASSES-DELETE-24: Web's cancel dialogs fit a phone's width (rule 12, PAD-971)
- **Given** the web app at 375 px wide, a reason typed and its preview shown, in the one-off delete dialog and in the recurring one (the scope choice)
- **When** the coach scrolls the dialog from top to bottom
- **Then** nothing in the dialog is wider than the dialog: the reason, "Repor mensagem original", the message editor, the preview and the scope buttons (their descriptions wrap) stay inside it, with no sideways scroll
- **And** the delete or scope buttons and Cancelar can be scrolled into view, inside the screen's width
test: `frontend/apps/web/e2e/schedule-calendar/pad971-cancel-dialog-phone-width.spec.ts` › `[CLASSES-DELETE-24]` (one-off and recurring)

### Today (PAD-840)
- The only coach cancel is the delete: web `ClassScopeDialog` (delete mode, recurring) and the one-off
  `AlertDialog` in `ClassDetailSheet.tsx` (~2698), iOS's delete `AlertDialog` in `app/class/[id].tsx`
  (~2621); both call `removeClass(event, scope)` with `single` or `future`. No reason, no bulk cancel.
- Backend: `remove_class_service` (`services/lesson_service.py` ~2174) snapshots
  `collect_cancellation_recipients` before the removal and sends `notify_students_of_cancellation`
  after it (`services/system_messages.py` ~500-580). `update_lesson_status_service` (sets
  `status = "canceled"`) has no route and no client caller; it is not a cancel path and this spec does
  not use it.
- The ticket's "current message" ("Motivo indicado pelo professor …") exists nowhere in the code.

### Waves (PAD-840)
1. Phase 1 backend: rules 9-11, the migration (the `lessons.cancellation_reasons` column, `c840d1e2f3a4`,
   chained on PAD-753's `b753c2d3e4f5`), the preview route; -10 … -15.
2. Phase 1 clients: rules 12 and 14 on web and iOS together, locale keys in pt and en; -16, -17, -20, -21
   (-19, the read route, with wave 1).
3. `notifications.message-templates` -32 … -35 (the template, `{reason}`, the editor).
4. Phase 2 (rule 13, -18): its own work, not started.

### Open questions
- **What an edited message may contain (messages-m3, 25 Nov; review of PAD-840 phase 2).** A `{word}` that is not a placeholder is dropped from the override before it is sent (rule 5 of `notifications.message-templates`); a brace form with spaces or dots (`{ name }`, `{a.b}`) is not read as a placeholder and goes as typed; the rendered preview shows both as they will arrive. Not asked of the owner; reversible.
- **Q4.** (b) The checkbox ticked as soon as a reason is written: **yes (owner, 25 Nov 2026).** (a) Phase 1
  first and phase 2 later, and (c) the 200-character limit, were not asked again: the lead's picks,
  reversible.
- **Where the reason is kept (messages-m2, 2026-11-13; the lead can reverse it).** The brief said "a
  new nullable column on the cancelled occurrence", but the cancel deletes that row (rules 5-6) and a
  one-off's or a whole class's delete removes the class too. Picked: a JSON list on `lessons` for the
  removals that leave the class, the message metadata for the others (rule 11). Alternatives: (i) a
  `class_cancellations` table with no foreign key to the class, which survives every delete
  (a migration and a model more, and a reader nobody has asked for yet); (ii) keep it only in the
  message metadata (no migration). Rec.: as picked.
- **Showing the reason later (owner; the lead, 2026-11-13).** The ticket wants the reason visible later in the class
  detail or history; a deleted one-off class has no detail to show it in. Phase 1 shows the list on the surviving
  series' detail only. Keeping cancelled occurrences as rows (status `canceled`, which the model already has) would
  change classes.delete rules 1-8 and the calendar: a later ticket if the owner wants it. (The series-detail list is
  rule 14, -19 … -21.)
- **The preview is rendered by the server (messages-m2).** The rendering rules (empty phrases,
  connectors, locale) live in `_format_template`; a client copy would drift. One debounced request per
  edit; offline, the dialog shows no preview and still cancels.
- **The sentence names the coach in the third person ("Motivo indicado pelo professor").** Kept as the
  ticket wrote it, as PAD-928 did with its removal texts; the message is sent from the coach's own
  account, so "Motivo: {reason}" is the shorter alternative (a one-line change).
