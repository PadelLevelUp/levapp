---
id: classes.edit
status: implemented
depends_on: [classes.create]
serves: [P-CLASSES-2]
governed_by: []
---

# classes.edit


### Intent
Edit a class or a specific instance. Supports editing single occurrences or all future occurrences of a recurring class.

### Rules
1. `POST /api/app/edit_class` `{event, scope, updates}` edits a class: the series when `scope` is
   `future`, one occurrence when it is `single` (rule 7 says what is written).
2. (Folded into rule 1, decision 2026-11-10: there is no PATCH route; the old `POST /lesson/<id>`
   went with PAD-92.)
3. Scope parameter: `single` (just this occurrence) or `future` (this and all future)
4. **Instance overrides are nullable columns; NULL inherits (PAD-275, audit M1b).** A materialised occurrence stores only what differs from its lesson: `overwrite_title` is written only when the value differs from `lesson.title` (materialisation leaves it NULL, so a series rename reaches every occurrence that was not renamed on its own); `level_id` NULL inherits `default_level_id` (as today); `max_players_override` NULL inherits `lesson.max_players` through `LessonInstance.effective_max_players` (HELD: the column and its migration wait for the owner's decisions 9–11 of the 2026-09-11 list — until then `max_players` stays the copied column); start and end times stay copied, because an occurrence's time is its own fact once a single edit moves it. `overriddenFields` in the class-instance payload is **derived** from the non-NULL overrides; the `overridden_fields` text column is never written and is dropped with the migration
5. *(Retired by PAD-944 wave 2b, `notifications.config` rule 18: no old-engine job is armed, moved or cancelled any more.)* Changing lesson time reschedules all future reminder/invitation jobs
6. **Court (PAD-194).** `updates.courtId` sets the class's court (null clears it; omitted leaves it);
   it must belong to the class's club (`clubs.courts` rule 6). A "this and future" split copies the court.
   One occurrence of a series may have a court of its own (`clubs.courts` rule 9, PAD-513).

7. **What was sent is what is written (PAD-387, B-136; times PAD-508, B-275).** `POST /api/app/edit_class` writes only the
   keys present in `updates`; an omitted key — `isRecurring` and `recursUntilSeasonEnd` included — is
   left alone. What a present `null` or `""` does depends on the column, decided per key:
   - **Series scopes (`future`, `all`, and a `Lesson` event):** `levelId` clears to "all levels";
     `color` clears; `courtId` clears (rule 6). `recurrenceEnd` may NOT be emptied while the lesson
     has a recurrence rule — a NULL end means "recurs forever" downstream, the create path refuses to
     make one (PAD-90) and `calendar.seasons` rule 10 forbids it — so it is answered 400. An explicit
     `recurrenceEnd` is the coach's: it sets `recurs_until_season_end` to false, so a later season
     save does not re-cap it. `name` and `maxPlayers` cannot be empty (0 is not a legal capacity): a
     present empty value is answered `400 {"error": "invalid_fields", "fields": [...]}` naming every
     such field, and nothing is written. The 400 is decided on the whole payload before any path
     writes or forks the series.
   - **A single occurrence (`single`):** an occurrence has no colour or end date of its own —
     those keys are accepted and ignored. Its court is its own (`clubs.courts` rule 9, PAD-513): a
     court is stored on the occurrence, or refused by name, never accepted and dropped. A cleared `levelId` sets the occurrence's level to NULL,
     which INHERITS the series level (rule 4), not "all levels". An empty `name` is refused as above;
     the title override is dropped only by resending the series title (rule 4), and it is touched
     only by an edit that sent `name`.
7b. **The editor's time field (PAD-508).** The web class editor's start and end are the field of
   `classes.create` rule 8b (type or pick, quarter-hour list, never empty, end list with lengths;
   web only, for the reason given there) and rule 8c (PAD-559: wheel, keyboard, touch, combobox
   roles; the end refused in the field when typed at or before the start). When the coach moves the start to or past the end, the end
   moves with it and keeps the class's length (an hour when it had none), never past 23:59; an end
   still after the new start is left alone. An end typed at or before the start is refused before
   anything is sent, with the same message as the new-class sheet.
7c. **The iOS editor refuses an end before the start (10 Dec 2026, orchestrator's go).** On the
   iOS class screen's edit mode, the end field refuses an end at or before the start as the new-class
   screen's does (rule 8c's guard: it snaps and says "Tem de ser depois da hora de início" under the
   field), and Save refuses a start and end out of order with the same reason before any dialog;
   nothing is sent. The check runs only when the edit changes the times, so a stored class is never
   blocked by a field the edit does not touch. A 00:00 end is treated as the new-class screen treats
   it today (`classes.create` rule 8f).
8. **Moving an occurrence moves its weekday in the series (PAD-464, B-216).** When an edit moves a
   recurring class from `event_date` to another date, the series' `daysOfWeek` swaps the old
   weekday for the new one, in the calendar's convention: **0 = Sunday … 6 = Saturday**
   (`calendar_tools.WEEKDAY_MAP`, date-fns `getDay`), never ISO. Sunday is the day the two
   conventions disagree on, so moving onto a Sunday adds 0 and moving off a Sunday removes 0.

9. **The coach adds and removes students when editing a class, on web and in the mobile app (iOS
   and Android) (PAD-474, B-239).** In edit mode both shells replace the participant list with the
   picker of `classes.create` rule 10, seeded with the class's current participants. The change is
   sent as `updates.addPlayers` / `updates.removePlayers`, the ids added and removed; unticking a
   student and ticking them again sends nothing. **(PAD-842)** The two lists are compared by the
   player id's value, whatever its type: the payload's participant ids are numbers and the picker's
   are strings, and a web diff that compared them as they came sent one re-ticked student in both
   lists. Both shells take the two lists from one helper in `@levelup/config`
   (`diffParticipants`). The server never applies both to one student: a player named in both lists (an older
   client) is left as they were, neither enrolled nor removed, and told nothing; the rest of the edit
   applies. On 8 Nov this deleted the row a re-add had just restored, after the student had already
   been told "adicionei-te". It applies at the scope the coach picks (rule 3):
   `single` changes this occurrence (`classes.instance-enrollment` rule 4), `future` changes the
   series roster. Adding students runs the eligibility warning first (`eligibility.enforcement`
   rule 7d). An edit that changes only the participants is an edit, never dropped as "no changes".
   The picker applies no cap at `maxPlayers`; it shows the count.
   **(PAD-515, B-343; wording unconfirmed) `future` starts at the occurrence the coach is on,
   whichever model the client names.** Both shells keep `event.model = "Lesson"` for an
   occurrence of a series after it has been materialised under them (a read, an attendance
   confirm, an auto-invite — the seam B-046 named for `single`). On that path a future edit
   changed the series only, so an added student appeared from the next *virtual* occurrence on
   and the class on screen kept its old roster. Now the `Lesson` path, like the `LessonInstance`
   path, also applies the edit — roster, title, time, every sent field, rule 4's overrides
   included — to every occurrence already materialised from the boundary on, the current one
   first. Occurrences before the boundary are untouched; a forked series takes its materialised
   occurrences with it. The change is one server path both shells call, so it ships to web and
   iOS at once.
   **What the walk leaves alone (#564 review).** It is a series edit, not the coach's hand on
   each occurrence: an occurrence that has **ended** is a record and is not touched, a
   **canceled** one is not touched, a presence the coach has **validated** is not removed (it is
   theirs to change on the attendance sheet), and an added student is enrolled as `roster` —
   told once by the series add (PAD-330), never once more per materialised occurrence.
   **The notifications switch is one of the sent fields (PAD-793, B-709).** `notificationsEnabled`
   reaches the walked occurrences like the rest (`notifications.toggle-class` rule 3c); before
   PAD-793 it was written to the series only.

10. **Leaving a class ends its edit; leaving with unsaved changes asks first (PAD-525, B-341; rule
   number unconfirmed).** Edit mode and its draft belong to ONE class on ONE opening of its
   panel (web `ClassDetailSheet`, iOS `app/class/[id]`). They never outlive it: closing the web
   sheet (its X, Escape, a click outside) or opening another class in it, and leaving the iOS
   screen (its back button, a swipe back, a navigation that replaces it) or arriving at another
   class on it, all end edit mode and drop the draft, so the next class opens in view mode showing
   its own values. Before PAD-525 the web sheet stayed mounted across a close with `isEditing` and
   the old draft intact, and the next class rendered over the previous class's edits.
   - **Unsaved means different from the loaded class, by value** (`settings.unsaved-edits`
     rule 2): the fields of `EDITABLE_FIELDS` plus the participant diff — the same comparison the
     save makes (`diffInstance`/`diffParticipants` on web, `hasClassEditChanges` on iOS). An edit
     undone by hand is clean. The explicit Cancel button never asks: cancelling is the answer.
   - **With unsaved changes, leaving asks** "Descartar alterações?" / "Discard changes?", a
     sentence saying this class's changes are not saved, and two actions: **Descartar** /
     Discard (leave; the draft is dropped, nothing is sent) and **Continuar a editar** / Keep
     editing (stay; the panel stays open on the same class, every edit where it was). Copy
     `classDetail.unsavedChanges.*`, pt and en, both shells; the dialog and its actions carry the
     test ids `class-unsaved-dialog`, `class-unsaved-discard`, `class-unsaved-keep`.
   - **There is no Save in the prompt**, although the report asked for "guardar ou sair sem
     guardar". A save has its own sequence — the scope choice for a recurring class (rule 3), the
     overlap warning (PAD-159), the eligibility warning on added students
     (rule 9) — and a Save in a leave prompt would either skip those or nest them. The coach
     keeps editing and presses Save. Decided by the coordinator for the owner, 2026-10-07.
   - **With nothing unsaved, leaving asks nothing**, exactly as before.
   - **iOS:** while a draft is unsaved, swipe-back is off and the screen's own back button asks;
     any other removal is held by `usePreventRemove` and runs once Discard is chosen
     (`settings.unsaved-edits` rule 3's mechanism).
   - **Web limit, named:** the browser's Back/Forward and a programmatic `navigate()` do not ask
     (`settings.unsaved-edits` rule 6); the page unmounts and the draft goes with it.

11. **A save says what happened, and what it says is true (PAD-941).** The coach's Save shows
   "Aula atualizada" only when the server answered success, and the server answers success only
   once every field it was sent is written where the reads look for it. A capacity sent with scope
   `single` for a date whose occurrence is not materialised yet lands on the new occurrence's
   override (rule 4), exactly as on an occurrence that already exists: before PAD-941 the create
   path computed the override and the form layer dropped it, so the first "Só esta aula" capacity
   edit of a date answered 201, showed success and changed nothing; a second edit worked. A refused
   or failed save shows an error on web and iOS, never nothing and never success.

12. **The edit form shows the series' days, read-only (10 Dec 2026; the orchestrator's choice (a)).**
    The class payload (`POST /api/app/class_instance`) carries the series' `recurrenceRule` (the same
    parsed value as `serialize_lesson`), for a stored occurrence and a date not stored yet alike. On
    web, a recurring class's edit form marks the days of that rule on its weekday chips (rule 8's
    convention, 0 = Sunday) and the chips cannot be pressed: a series' weekdays change only by moving
    an occurrence (rule 8), never from the chips, and the save never sends a `recurrenceRule`. The
    new-event (block) sheet's chips, which do set the days, are unchanged. Why: the chips used to
    start empty, because the payload carried no rule, and a tick changed their colour but was never
    sent. On 10 Dec this read as an editable control that silently dropped the coach's choice. Web
    only: iOS's class screen has no weekday editor (criterion 26), so nothing there shows or drops
    the days.

### Acceptance Criteria

#### CLASSES-EDIT-1: An edit never follows the coach to another class (rule 10, PAD-525)
- **Given** classes "A" and "B" on the same day, and the coach editing "A" in the web sheet with
  its name changed to "A changed"
- **When** they close the sheet and choose **Descartar**, then open "B"
- **Then** "B" opens in view mode, titled "B"; the Edit button is offered and no Save button is
  shown

#### CLASSES-EDIT-2: Leaving with an unsaved change asks; Keep editing keeps everything (rule 10)
- **Given** the coach editing "A" with its name changed
- **When** they press Escape (web) or the back button (iOS)
- **Then** "Descartar alterações?" opens and the panel stays on "A"; **Continuar a editar**
  closes the question, and the name field still reads "A changed"
- **When** they leave again and choose **Descartar**
- **Then** the panel is gone, and "A" still has its saved name on the server

#### CLASSES-EDIT-3: Nothing unsaved, nothing asked (rule 10)
- **Given** the coach pressed Edit on "A" and changed nothing, or changed the name and typed it back
- **When** they close the sheet or go back
- **Then** no question appears, the panel closes, and reopening "A" shows view mode

#### CLASSES-EDIT-4: The coach adds and removes students in an edit (rule 9, PAD-474)
- **Given** a class with Ana
- **When** the coach edits it on the mobile app to add Bruno and remove Ana
- **Then** the save sends `addPlayers` `[Bruno]` and `removePlayers` `[Ana]`, and nothing else
- **Given** an edit that touches only the participants
- **Then** the change set is not empty and the save is sent
- **Given** an added student who fails the class's bar
- **Then** the eligibility warning names them before the save

#### CLASSES-EDIT-5: A participant edit lands at the chosen scope (rule 9)
- **Given** a recurring class whose roster is Ana, and a materialised occurrence of it
- **When** the coach adds Bruno with scope `single`
- **Then** only that occurrence has Bruno, and the series roster is unchanged
- **When** the coach adds Bruno with scope `future`
- **Then** the series roster has Bruno

#### CLASSES-EDIT-6: Moving onto or off a Sunday keeps the series' weekdays right (rule 8, PAD-464)
- **Given** a class recurring Monday and Wednesday (`daysOfWeek` `[1, 3]`)
- **When** the coach moves its Monday occurrence to Sunday
- **Then** `daysOfWeek` is `[0, 3]` and the series recurs on Sundays and Wednesdays
- **Given** a class recurring on Sundays (`[0]`)
- **When** the coach moves its Sunday occurrence to Tuesday
- **Then** `daysOfWeek` is `[2]` and the series no longer recurs on Sundays

#### CLASSES-EDIT-7: The editor sets the time from the list and by typing (rule 7b, PAD-508)
- **Given** a one-off class at 10:00–11:00 open in the web editor
- **When** the coach picks 11:00 as the start
- **Then** the end reads 12:00
- **When** they type "1030" in the end and save
- **Then** nothing is sent and the editor says the end must be after the start
- **When** they type "1215" in the end and save
- **Then** `edit_class` is sent with `startTime` 11:00 and `endTime` 12:15

#### CLASSES-EDIT-8: Edit single instance
- **Given** a recurring class with an instance on April 20
- **When** the coach edits that date with scope `single` and `updates: {"name": "Special Session"}`
- **Then** only the April 20 occurrence shows "Special Session", and its `overriddenFields` is `["title"]`

#### CLASSES-EDIT-9: Edit future occurrences
- **Given** a recurring class starting at 10:00
- **When** coach edits with scope `future` to start at 11:00
- **Then** the parent lesson template is updated
- **And** all future instances reflect the new time

#### CLASSES-EDIT-10: Capacity is an override only when it differs (rule 4)
- **Given** a class of 4 and a materialised occurrence of it
- **When** the occurrence is read
- **Then** `max_players_override` is NULL and `effective_max_players` is 4
- **And** raising the class to 6 makes the occurrence's effective capacity 6, while setting the occurrence's own capacity to 2 makes it 2 and lists `maxPlayers` in `overriddenFields`

#### CLASSES-EDIT-11: An emptied nullable field clears; an emptied required one is refused (rule 7)
- **Given** a weekly class "Thursday group" with level 5, colour #112233 and an end date
- **When** the coach sends `updates: {"levelId": null}`, then `{"color": ""}`, on scope `future`
- **Then** each answers 201 and the class has no level and no colour, the other fields unchanged;
  it is still recurring, and its end date is still there
- **When** the coach sends `{"name": "", "color": "#abcdef"}` or `{"maxPlayers": 0, "color": "#abcdef"}`
- **Then** the answer is 400 with `fields` `["title"]` / `["max_players"]` and the colour is unchanged

#### CLASSES-EDIT-12: A recurring class cannot lose its end date through an edit (rule 7)
- **Given** the same weekly class, ending 2027-03-01
- **When** the coach's web sheet sends `{"recurrenceEnd": ""}` (a cleared date input) or `null`
- **Then** the answer is 400 with `fields` `["recurrence_end"]`, and the end date is unchanged

#### CLASSES-EDIT-13: An explicit end date is the coach's (rule 7)
- **Given** a class created "until season end" (flag set, end 2027-07-31)
- **When** the coach sends `{"recurrenceEnd": "2027-01-15"}`
- **Then** the end is 2027-01-15, the flag is cleared, and the class is still recurring

#### CLASSES-EDIT-14: On a single occurrence a cleared level inherits (rule 7)
- **Given** the weekly class with level 5
- **When** the coach sends `{"levelId": null, "color": ""}` on scope `single`
- **Then** the answer is 201, the occurrence's own level is NULL and its effective level is 5, and
  the series is untouched

#### CLASSES-EDIT-15: An edit without a name keeps the occurrence's title override (rule 7)
- **Given** an occurrence renamed "Just today" through a single-scope edit
- **When** the coach edits that occurrence's capacity only
- **Then** it is still called "Just today"

#### CLASSES-EDIT-16: "This and future" reaches the occurrence the coach is on (rule 9, PAD-515)
- **Given** a weekly class with Ana whose occurrence today is already materialised, and the
  client naming the series (`model: "Lesson"`) with today's date
- **When** the coach adds Bruno with scope `future`
- **Then** Bruno is on today's occurrence, on every later materialised occurrence, and on the
  series roster
- **When** the coach instead removes Ana with scope `future`
- **Then** Ana is off today's occurrence and off the series roster
- **Given** the same class with today's and next week's occurrences materialised
- **When** the coach adds Bruno with scope `future` on next week's occurrence
- **Then** today's occurrence does not have Bruno; next week's and the forked series do
- **Given** Ana's presence on today's occurrence validated "present"
- **When** the coach removes Ana with scope `future`
- **Then** Ana is off the series roster and her validated presence on today's occurrence stays
- **Given** two materialised occurrences, when the coach adds Bruno with scope `future`
- **Then** Bruno receives one "added to class" message

#### CLASSES-EDIT-17: An edit writes only what changed (rule 7)
- **Given** a weekly class with a level, a colour, a capacity and an end date
- **When** the coach edits it with `updates` holding only a new name
- **Then** the name is written and every other field, the recurrence included, is as it was
- **And** the iOS save sends only the fields whose value changed, a cleared one as `null` and the automatic-invitations choice as true, false or null; with nothing changed it sends nothing and says so
test: `backend/padel_app/tests/test_pad367_falsy_values_at_the_route.py` › `test_edit_class_absent_keys_are_kept` (+11 more)

#### CLASSES-EDIT-18: On iOS, ticks follow the roster, a removal asks nothing, and neither a failed check nor capacity stops the save (rule 9)
- **Given** a coach editing a class's students on iOS
- **When** they tick a student of their roster, or untick one
- **Then** the draft gains or loses that student; unticking and ticking again leaves nothing to send, and an id that is not on the roster is not added
- **And** a save that only removes students runs no eligibility check
- **And** when the eligibility check itself fails, the save goes ahead
- **And** adding a student beyond `maxPlayers` is sent like any other
test: `frontend/apps/mobile/src/features/calendar/class-save-flow.test.ts` › `a removal alone runs no eligibility check` (+6 more)

#### CLASSES-EDIT-22: Unticking and re-ticking a student on web sends nothing (rule 9, PAD-842)
- **Given** a class whose participants carry Ana's player id as a number, and the picker's ids as strings
- **When** the coach unticks Ana and ticks her again, and saves
- **Then** the shared `diffParticipants` gives neither `addPlayers` nor `removePlayers`, and web's class edit takes its lists from it
- **And** ticking a new student Bruno gives `addPlayers` `[Bruno]` alone
test: `frontend/packages/config/src/participant-diff.test.ts` › `unticking and re-ticking a student gives neither list` (+1 more)

#### CLASSES-EDIT-23: The server never adds and removes one student in one edit (rule 9, PAD-842)
- **Given** a student whose accepted join request put her in an occurrence, who cancelled late, came back and cancelled again, so her row is `absent`
- **When** an edit of that occurrence names her in `addPlayers` (as a string) and in `removePlayers` (as a number), and also adds Bruno
- **Then** her row is still there and still `absent`, she gets no "adicionei-te", and her open vacancy stays open
- **And** Bruno is added as usual
test: `backend/padel_app/tests/test_pad842_edit_names_one_student_twice.py` › `test_an_edit_naming_a_student_in_both_lists_leaves_her_row_alone`

#### CLASSES-EDIT-19: An occurrence inherits what it does not override, and lists exactly its overrides (rule 4)
- **Given** a materialised occurrence of a weekly class
- **When** the series is renamed, or its default level changes
- **Then** the occurrence reads the new title and level, and `overriddenFields` is empty
- **When** a single-occurrence edit sets a title, a level or a capacity that differs from the series
- **Then** `overriddenFields` names that field; setting it back to the series' value, or the series taking that value, clears the override
test: `backend/padel_app/tests/test_pad275_series_and_overrides.py` › `test_c1_materialising_does_not_copy_the_title_so_a_rename_reaches_the_instance` (+4 more)

#### CLASSES-EDIT-20: A series edit leaves an ended or cancelled occurrence alone (rule 9, PAD-515)
- **Given** a weekly class with two materialised occurrences, the first already ended or cancelled
- **When** the coach adds a student with scope `future` from the first one's date
- **Then** the student is on the later occurrence and not on the ended or cancelled one
test: `backend/padel_app/tests/test_pad515_future_edit_reaches_the_current_occurrence.py` › `test_a_series_edit_leaves_an_ended_occurrence_alone` (+1 more)

#### CLASSES-EDIT-21: A single edit lands on the date's one occurrence, existing or new (rule 3)
- **Given** a class whose date already has an occurrence with confirmed attendance
- **When** the coach edits that date with scope `single`
- **Then** that occurrence is edited, its attendance is kept, and no second occurrence exists for the date
- **And** on a date with no occurrence yet, the edit creates exactly one, carrying the override
test: `backend/padel_app/tests/test_edit_single_on_materialised_date.py` › `test_single_edit_on_a_materialised_date_edits_that_instance` (+1 more)

#### CLASSES-EDIT-24: A capacity edit lands on the dates it names, materialised or not (rules 4, 11, PAD-941)
- **Given** a weekly class of 16 with no occurrence materialised on a future date
- **When** the coach sets that date's capacity to 12 with scope `single`
- **Then** that date reads 12 in the calendar and in the class read, the dates before and after it
  read 16, and the series is still 16
- **And** a second date set to 12 with scope `single` once it is materialised reads 12 too
- **When** the coach sets a later date's capacity to 10 with scope `future`
- **Then** that date and every later one read 10 and the earlier ones keep their own capacity

#### CLASSES-EDIT-25: A failed save shows an error, never success (rule 11, PAD-941)
- **Given** a coach saving a class edit in the iOS app
- **When** the server answers success
- **Then** "Aula atualizada" shows and the draft closes
- **When** the server answers an error, or does not answer
- **Then** an error shows, no success message shows, and the edit is not reported as saved

#### CLASSES-EDIT-26: The weekday chips of a recurring class's edit form read in the app's language (PAD-970)
- **Given** a recurring class open for editing on web in a Portuguese app
- **When** the coach looks at the weekday chips under "Recorrente"
- **Then** they read S T Q Q S S D, Monday first, and in an English app M T W T F S S
- **And** each chip's accessible name is the full name of its day in the app's language
- **And** iOS's class screen has no weekday editor (it edits the end date only), so nothing there repeats the letters
test: `frontend/apps/web/src/components/calendar/ClassDetailSheet.weekdayChips.test.tsx` › `[CLASSES-EDIT-26]`

#### CLASSES-EDIT-27: A recurring class's edit form shows its days, and the chips cannot change them (rule 12)
- **Given** a class recurring on Mondays and Wednesdays (`daysOfWeek` `[1, 3]`)
- **When** the coach opens it, as a stored occurrence or as a date not stored yet, and starts editing on web
- **Then** the payload carries `recurrenceRule` `{"frequency": "weekly", "daysOfWeek": [1, 3]}`, and the Monday and Wednesday chips show as selected, the rest not
- **And** every chip is disabled: pressing one changes nothing, and saving another edit sends no `recurrenceRule`
test: `backend/padel_app/tests/test_class_payload_recurrence_rule.py` › `[CLASSES-EDIT-27]`, `frontend/apps/web/src/components/calendar/ClassDetailSheet.weekdayChips.test.tsx` › `[CLASSES-EDIT-27]`

#### CLASSES-EDIT-28: An edit that would end a class at or before its start is refused, at every scope (classes.create rule 8e)
- **Given** a class from 18:00 to 19:00
- **When** the coach edits only its start to 19:30, or only its end to 17:00, with scope `single` or `future`
- **Then** the answer is 400 with `code` `end_before_start`, and the class and its occurrences keep their times
- **And** an edit to 18:30–19:30, or to an end of 00:00 (rule 8d), is saved as before
test: `backend/padel_app/tests/test_class_end_after_start.py` › `[CLASSES-EDIT-28]`

#### CLASSES-EDIT-29: The iOS editor refuses an end at or before the start with the reason, sending nothing (rule 7c)
- **Given** a class from 18:00 to 19:00 open in the iOS class screen's edit mode
- **When** the coach sets the end to 17:00 or 18:00, or the start to 19:30, and taps Save
- **Then** Save is refused with `classDetail.new.mustBeAfterStart` before any overlap or scope dialog, and nothing is sent
- **And** the end field refuses an end at or before the start in the field, with the same line under it
- **And** an edit that does not change the times (a name only) is not refused, whatever the stored times
test: `frontend/apps/mobile/src/features/calendar/class-save-flow.test.ts` › `[CLASSES-EDIT-29]`

#### CLASSES-EDIT-30: The end-before-start check reads the times of every row the edit writes (classes.create rule 8e)
- **Given** a weekly class from 18:00 to 19:00 whose occurrence on one date was moved to its own times (20:00–21:00, or 16:00–17:00)
- **When** the coach edits only the end (or only the start) of that occurrence named through its series, or of the series from an earlier date with scope `future`, or of the series from that moved occurrence with scope `future`, and the time it does not send would leave any row it writes ending at or before its start (the occurrence 20:00–19:30, the occurrence 20:00–18:30, the series 18:00–17:30)
- **Then** the answer is 400 with `code` `end_before_start`, before anything is written, and the series and the occurrence keep their times
- **And** a `future` edit that leaves every row in order (an end of 21:30: the series 18:00–21:30, the moved occurrence 20:00–21:30) is saved as before
- Why: the check compared the edit with the series' times, or with the one occurrence named, while the edit also writes the others, and each row keeps its own start or end when the edit does not send it. Both editors send only the time that changed, so the `future` cases are reachable from the form. Found 10 Dec 2026 (question from the iOS stream).
test: `backend/padel_app/tests/test_class_end_after_start.py` › `[CLASSES-EDIT-30]`
