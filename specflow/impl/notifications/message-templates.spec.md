---
id: notifications.message-templates
status: implementing
depends_on: [notifications.config]
serves: [P-NOTIFICATIONS-3]
governed_by: []
---

# notifications.message-templates


### Intent
Customize the text of notification messages sent to players.

### Rules for a session on the new engine (PAD-913)
Which engine runs a session is `notifications.config` rule 18. **For an old-engine session every rule
below holds as written.** For a session on the new engine (the swap, PAD-912; swap
plan §6.4) the items in the table are replaced and the readings below
hold; the rest hold unchanged. Not marked inline: this section is the one place. When every coach is
drained, the old engine is deleted and the replaced items go with it.

| Item | For a new-engine session | Source |
|---|---|---|
| Rule 15 (no `spot_filled` message) | a fill retires nothing (D4); a Yes into a full session gets const:KIND_SORRY with the waiting-list offer (never another offer: the owner, 2026-11-12) | `notifications.engine-answers` rules 3, 4 — folded (PAD-944 spec wave) |
| Rule 16 (`{side}` only in `waiting_list_invite`) | any invitation names a side only when it is outside the student's subset | `notifications.engine-planning` rule 9 — folded (PAD-944 spec wave) |
| Criterion 14 | replaced with rule 15 | — |

**Since PAD-944 wave 6 (the reading for the rows above):** the old engine's `spot_filled` retirement and its
`waiting_list_invite` side wording are gone with the old engine (`notifications.config` rule 18). Rules 15 and 16
hold for no session any more; `notifications.engine-answers` rules 3, 4 and `notifications.engine-planning`
rule 9 are the ones that run. The old text stays as the record, owner wording included.

Readings:
- Rule 2: templates are needed for const:KIND_ADDED, const:KIND_SIDE_MOVED and the coach alert (const:ALERT_NO_CANDIDATE); const:KIND_WAITING_LIST_INVITE uses today's `waiting_list_invite`, and const:KIND_SORRY today's `waiting_list_offer` ("spot taken, join the list?", the same message), so a coach's own text for either carries over (`notifications.engine-answers` rule 11).
- Rule 3 and criteria 5, 7: the engine's attendance requests render through today's `reminder` templates (`notifications.engine-timeline` rule 2: the recipients change, not the message).
- Criteria 6, 8, 9: a new-engine invitation renders through `invite`, or `waiting_list_invite` from a waiting list.

The new-engine templates (swap step 8, PAD-920). **The default texts below are proposals awaiting the
owner's approval (Open questions); the keys, placeholders and editor places are not.**
- **N1. Three new keys**, in both default dicts (`DEFAULT_MESSAGE_TEMPLATES`, `_PT`), and the two
  editable ones in the `MessageTemplates` type (`coach_no_candidate` stays out, as the other
  non-editable keys do). Each key's name is its kind's, except `waiting_list_added`
  (`notifications.engine-answers` rule 11):

  | Key | Sent for | Proposed en | Proposed pt |
  |---|---|---|---|
  | `waiting_list_added` | const:KIND_ADDED | `Hi {name}, a spot opened in the class on {weekday} at {time} and you were on the waiting list, so you're in{side}. If you can't make it, let me know. 🎾` | `Olá {name}, abriu uma vaga na aula de {weekday} às {time} e estavas na lista de espera, por isso já estás inscrito{side}. Se não puderes ir, avisa. 🎾` |
  | `side_moved` | const:KIND_SIDE_MOVED | `Hi {name}, in the class on {weekday} at {time} you'll play on the {sideName} side. See you there!` | `Olá {name}, na aula de {weekday} às {time} vais jogar do lado {sideName}. Até já!` |
  | `coach_no_candidate` | the coach alert, const:ALERT_NO_CANDIDATE | `{class} on {weekday} at {time}: {count} open spot(s){side} and nobody left to invite automatically.` | `{class} na {weekday} às {time}: {count} vaga(s) por preencher{side} e já não há ninguém para convidar automaticamente.` |

  `waiting_list_added` is not named `added`: a key `added` would read as today's `added_to_class`, which
  means another message (`notifications.engine-answers` rule 11's invariant). `waiting_list_placed` is not reused: a stored
  `waiting_list_placed` text is ignored since PAD-446 (rule 2).
- **N2. Two new placeholders.** `{sideName}` is the bare side word ("left" / "esquerdo", "right" /
  "direito"), filled for `side_moved` only; `{count}` is the alert's uncovered spots, filled for
  `coach_no_candidate` only. Both are stripped to "" anywhere else, as `{side}` is (rule 16's mechanism).
  `{side}` keeps its phrase (" (left side)" / " (lado esquerdo)") and is filled for
  `waiting_list_added` and `coach_no_candidate` when the offer or the spot type has a side
  (`notifications.engine-planning` rule 9 decides when an invitation names one).
- **N3. The web editor.** `waiting_list_added`
  joins "Lista de espera" / "Waiting list" after `waiting_list_invite`; `side_moved` joins "Adicionado a
  uma aula" / "Added to a class". `coach_no_candidate` is not editable: it is a message to the coach
  themselves. Labels and descriptions (`settings.templates.labels.*`,
  `.descriptions.*`, both locales): `waiting_list_added` "Entrada automática da lista de espera" / "Placed from the waiting
  list", "Enviada quando a entrada automática põe um aluno da lista de espera numa vaga." / "Sent when
  automatic entry places a waiting-list student in a spot."; `side_moved` "Lado definido" / "Side set",
  "Enviada quando um aluno que joga dos dois lados fica com o lado final." / "Sent when a student who
  plays both sides is given their final side.". `waiting_list_offer`'s description becomes "Enviada
  quando um aluno diz que sim a uma vaga que já foi ocupada, oferecendo a lista de espera." / "Sent when
  a student says yes to a spot that was already taken, offering the waiting list." (it is now
  const:KIND_SORRY's text, `notifications.engine-answers` rule 11). iOS has no editor (Notes).
- **N4. Rules 5, 8, 9 hold for the new keys**: fully substituted, a blank stored text falls back to the
  default, nothing blank is sent.

### Rules
1. Templates stored in `notification_configs.message_templates` JSON
2. Template keys: invite, confirm, decline, spot_filled, reminder, reminder_followup, reminder_confirmed, reminder_declined, waiting_list_offer, waiting_list_invite. (PAD-446: `waiting_list_invite` replaces `waiting_list_placed`; a stored `waiting_list_placed` text is ignored.) Since PAD-501, `spot_filled` is sent only to a student whose pending join request was closed because the class filled (`classes.join-requests` rule 10); see rule 15
3. Templates support placeholders (player name, class name, date, time). The templates that describe a class (invite, reminder, reminder_followup, waiting_list_invite, class_cancelled) accept `{name}`, `{level}`, `{weekday}`, `{time}` and, since PAD-430, `{type}`, `{date}` and `{court}` (rules 12–14) and, since PAD-836, `{duration}` and `{club}` (rules 21, 22); the web settings editor lists all seven beside each of the four editable ones. The two `added_to_class` templates (`classes.instance-enrollment` rule 11, PAD-330) accept the same seven plus `{class}` (the class title) and `{when}` (rule 17)
4. Updated via `POST /api/app/notify/config`
5. Placeholders must render fully substituted with concrete values — a rendered message never contains a raw placeholder token (`{level}`, `{weekday}`, etc.) or a filler artifact such as the literal word "this" in a placeholder slot
6. The `{weekday}`, date, and time placeholders render in the **recipient coach's locale** (see settings.language), formatted via Flask-Babel — e.g. `pt` → "quarta-feira", `en` → "Wednesday". Never manually string-built from English day/month names. Fallback locale is Portuguese
7. When a class instance has no assigned level, the `{level}` phrase disappears whole: the placeholder renders an empty string (no filler word) **and the genitive connector directly before it goes with it** — `de`, `da`, `do` in Portuguese, `of` in English — so "aula de {level} esta {weekday}" reads "aula esta quarta-feira" and "aula de {level} de {weekday}" reads "aula de quarta-feira". An empty string alone is not enough: a coach's own text often puts `{level}` after "de" — every Portuguese default did until PAD-830 (rule 20), and a coach who saved those texts still has them (PAD-346, B-098). Any other word before the placeholder is left as the coach wrote it; the formatter then collapses doubled spaces and space-before-punctuation
8. Every template key always resolves to non-empty text. A stored template that is missing, `null`, not a string, or blank/whitespace-only falls back to the built-in default for the resolved locale (`DEFAULT_MESSAGE_TEMPLATES_PT` for `pt`, `DEFAULT_MESSAGE_TEMPLATES` for `en`). This applies to **every** template key, not just the reminder ones
9. The system never sends a message whose rendered body is empty or whitespace-only. If, after placeholder substitution and the rule-8 fallback, the text is still blank, the message is not sent at all
10. The fallback is resolution-time only: the stored JSON is never rewritten, so a blank the coach saved stays blank in `notification_configs.message_templates`. Every *read* resolves it — `GET /api/app/notify/config` returns the resolved (non-blank) templates, so the settings UI never presents an empty textarea for an un-customized key
11. Template defaults are resolved in the coach's own locale on every path, including the reminder-response, cancellation, invitation-response and waiting-list paths (which previously fell back to the English defaults regardless of `settings.language`)
12. `{type}` renders the class's type (`lessons.type`) as one word in the **coach's** locale, like every other placeholder (rule 6): `academy` → "academia" / "academy", `private` → "privada" / "private". The coach writes the template in one language, so the type word follows the template's language, not the recipient's (PAD-430 decision; the ticket's "recipient language" is met for every recipient who shares the coach's language, which is the only case a single-language template can serve)
13. `{date}` renders the class's start date as `dd/mm` (zero-padded day and month, no year, e.g. "23/02"), from the same wall-clock start the `{weekday}` and `{time}` placeholders use; it is locale-independent
14. `{court}` renders the name of the class's court (`lessons.court`, clubs.courts rule 6; for an occurrence, its own court first, clubs.courts rule 9, PAD-513) and is empty when the class has no court. An empty `{court}` leaves no broken text: the placeholder renders empty and the connector directly before it goes with it — rule 7's genitives plus the locative prepositions `em`, `no`, `na`, `in`, `on`, `at` — then an empty pair of brackets, `()` or `[]`, is removed and rule 7's space/punctuation collapse runs; a message the empty placeholder left starting on punctuation ("No {court}, às {time}.") loses it and its first letter is capitalised ("Às 19:00."). A template the coach opened on punctuation ("- Lembrete: …") keeps it as written. So "aula às {time} no {court}." reads "aula às 19:00." and "aula ({court})" reads "aula". Any other word before it is left as the coach wrote it. None of the built-in defaults use `{type}`, `{date}` or `{court}`; they are opt-in for the coach
15. **No message for an invitation or spot outcome the student already sees (PAD-501; owner: "no message when an invitation expires or the spot is filled").** The `spot_filled` text is not sent:
    - to the other candidates when someone else takes the spot: their invitation shows "Vaga preenchida" (`notifications.invitations` rule 15);
    - to a student whose "yes" arrived after the spot went: the answer reports `spot_filled` / `spot_filled_waiting_list_offered`, both shells show it, and the bubble records it and offers the waiting list; no offer message is sent (PAD-621);
    - to a student whose come-back is refused because the class is full (`attendance.confirm` rule 26): the screen that sent it shows the refusal.
    It is still sent when a pending join request is closed because the class filled (`classes.join-requests` rule 10): the request card's "superseded" is a passive signal and the requester gets nothing else. The web settings editor describes the template that way. iOS has no template settings.
16. `{side}` (PAD-446; numbering unconfirmed) is filled only in `waiting_list_invite`: when the
    vacancy's side is `left` or `right` it renders ` (left side)` / ` (right side)` in the coach's
    locale (pt ` (lado esquerdo)` / ` (lado direito)`), leading space and brackets included; for a
    `both` or empty side it renders as nothing. The default texts put it right after the time, so a
    spot without a side reads as an ordinary sentence. In any other template `{side}` renders as
    nothing.
3a. **Every placeholder in every template (PAD-670; numbering unconfirmed).** Every template key
   of rule 2, plus `waiting_list_confirm`, `added_to_class`, `added_to_class_coming`,
   `class_cancelled`, `removed_from_class` and `removed_from_series` (the last two since PAD-928), is about one student and one class, and each is rendered through
   `_format_template` with the same set of values: `{name}`, `{level}`, `{weekday}`, `{time}`,
   `{day}`, `{type}`, `{date}`, `{court}`, `{duration}`, `{club}`, `{class}` and `{when}` (`{duration}` and
   `{club}` since PAD-836). One helper builds that set for
   a student and a class (`template_variables`), so a placeholder the coach types into ANY field
   is replaced when the message is sent — before PAD-670, `confirm`, `decline`, `spot_filled`,
   `reminder_confirmed`, `reminder_declined`, `waiting_list_offer` and `waiting_list_confirm`
   were sent raw and a `{day}` typed there reached the student as `{day}`. `{side}` stays filled
   only in `waiting_list_invite` (rule 16) and renders as nothing elsewhere. The web editor
   offers the insert-placeholder badges and the live preview (rule 19) under every field it
   edits. Rules 5, 7 and 14 (no raw token, empty phrases disappear with their connector) apply to
   every template. A send site whose class is unknown (none today) would pass empty values, which
   rule 7 already renders cleanly. iOS has no template editor (Notes): the rendering is server
   side and reaches every recipient.
17. **The class-when suffix names the day (PAD-519; numbering unconfirmed).** One formatter
    (`_format_when`) writes the " on <day> at <time>" phrase that the system's own, non-editable
    notices append to a class title — the coach's "entrou na lista de espera de …" notice
    (`classes.academy-class-booking` rule 6), the join-request notices to the coach and the
    student (`classes.join-requests` rule 15), the late-cancel and late-return notices to the
    coach — and that fills `{when}` in the two `added_to_class` templates. For an **occurrence**
    it carries the day of the month in rule 13's `dd/mm` form, then the weekday in brackets, then
    the time: pt ` no dia 10/04 (sábado) às 18:00`, en ` on 10/04 (Saturday) at 18:00`. "dia" is
    masculine, so Portuguese no longer switches `na`/`no` on the weekday. For a **series** (a
    Lesson, whose start is only its first occurrence — `added_to_class` on a coach's add to the
    whole class) the phrase stays weekday-only, ` na segunda-feira às 10:00` / ` on Monday at
    10:00`: a recurring enrolment must not be dated. The weekday follows rule 6 (Babel, the
    coach's locale); with no start the phrase is empty, and with a start whose weekday Babel
    cannot name it is ` no dia 10/04 às 18:00` / ` on 10/04 at 18:00`. The
    coach-editable templates are untouched: `{date}` stays opt-in there (rule 14). Since PAD-815
    (rule 27, owner 26 Nov 2026) the Portuguese built-in `invite` names the day with `{day} {date}`
    and the other Portuguese built-ins of rule 27 with `{day}`; the English built-ins still read
    weekday-only.
    **Weekday-first form (PAD-678; numbering unconfirmed).** One notice puts the weekday before the
    date: the student's "Está marcado!" on an accepted join request (`classes.join-requests`
    rule 19). The same formatter writes it: pt ` na sexta-feira, 16/10, às 09:00` (`no` for
    sábado/domingo, as for a series), en ` on Friday, 16/10, at 09:00`. Every other notice keeps the
    ` no dia 10/04 (sábado) às 18:00` form above.
18. **`{day}` says the class's day naturally (PAD-549; numbering unconfirmed).** Accepted by every
    template that describes a class (rule 3). It is computed when the message is rendered — in the
    engine, the moment it is sent, so a message held by quiet hours past midnight is right — on the
    club's wall clock, in the coach's locale. **Only the next-week form carries a preposition in
    Portuguese** — "na próxima segunda-feira" / "no próximo domingo" (owner decision, PAD-561,
    B-463; it reversed PAD-549's "no preposition inside"); "hoje", "amanhã", "esta sexta-feira" and
    "dia 23/10" carry none. The field therefore fits sentences like "A aula é {day} às {time}" and
    "Lembrete: {day} às {time}"; "para {day}" reads "para na próxima…" for a next-week class, and
    the help (rule 19) says so. Weeks run Monday to Sunday:
    | The class is | pt | en |
    |---|---|---|
    | the same day | hoje | today |
    | the next day | amanhã | tomorrow |
    | two days on | esta terça-feira / este sábado | this Tuesday |
    | later this week | esta sexta-feira / este sábado | this Friday |
    | any day next week | na próxima segunda-feira / no próximo domingo | next Monday |
    | later, or past | dia 23/02 | 23/02 |
    **Two days on is named by its weekday, in the this-week form, even across the week boundary
    (PAD-939, owner's ticket, 26 Nov 2026).** "depois de amanhã" made students read the class as the
    next day; a Sunday invitation for a Tuesday class now reads "esta terça-feira" / "this Tuesday",
    never "na próxima terça-feira", which would read as a week later. "hoje" and "amanhã" stay; three
    days on or more follow the week rule as before.
    The four choices (name, no preposition, week boundary, send time) were the coordinator's, from
    the ticket's "to validate" table, and were relayed to the owner as information (2026-10-08).
    No English built-in default uses `{day}`; since PAD-815 (rule 27) the Portuguese built-ins of
    `invite`, `confirm`, `reminder`, `reminder_followup`, `reminder_declined` and
    `waiting_list_invite` do, and every path that sends them fills it (rule 3a).
19. **The editor explains templates and previews them (PAD-549; numbering unconfirmed).** The web
    settings editor opens with how a template is built (free text plus fields replaced when the
    message is sent) and a table of every field with what it means and an example, and shows a live
    preview under each class template. Examples and previews come from
    `POST /api/app/notify/template_preview` (coach only): the template rendered by the real
    formatter with example values for a sample class tomorrow at 18:00, plus each example — so the
    help cannot drift from what is sent. iOS has no template editor (Notes, PAD-430), so this is web
    only; `{day}` itself renders server-side and reaches every recipient.
20. **No default shows the student the class level (PAD-830; numbering unconfirmed).** The class
    level is the coach's own grading, so no built-in default, in either locale, contains `{level}`:
    `invite`, `reminder`, `reminder_followup`, `waiting_list_invite`, `class_cancelled`, and the
    new-engine `waiting_list_added` and `side_moved` (new-engine section N1) name the class by its
    day and time only. Each new text is the old one with the level phrase gone, as rule 7 already
    rendered it for a class with no level; PAD-815 (rule 27) has since replaced ten Portuguese
    texts, none with `{level}`. `{level}` stays a supported placeholder (rules 3, 3a)
    and stays in the web editor's list: a coach who writes it into their own text still gets the
    level rendered. Stored texts are never rewritten (rule 10), so a coach whose saved templates
    hold an old default keeps it, `{level}` included.

21. **`{duration}` is the class's length in minutes (PAD-836; numbering unconfirmed).** It renders
    the whole number of minutes from the class's start to its end, then a space and the unit word:
    "60 min", "90 min", "75 min"; never hours ("1h30"). The times are the occurrence's own
    (`lesson_instances.start_datetime` / `end_datetime`) for a message about an occurrence, and the
    lesson's for a message about a whole series (an `added_to_class` on the series, rule 17). The
    unit word follows the coach's locale like every placeholder (rules 6, 12) and is `min` in both
    `pt` and `en`. A class with no end, or an end not after its start, renders `{duration}` empty,
    and rule 7's connector rule applies. Accepted by every template (rule 3a); no built-in default
    uses it.
22. **`{club}` is the name of the class's club (PAD-836; numbering unconfirmed).** It renders
    `lessons.club`'s name; an occurrence takes its lesson's club (an occurrence has no club of its
    own). The class's club is the only source: a coach at several clubs (PAD-835) changes nothing
    here. Empty, it behaves exactly like an empty `{court}` (rule 14): the placeholder renders
    empty, the connector directly before it goes with it (rule 7's genitives plus `em`, `no`,
    `na`, `in`, `on`, `at`), an empty pair of brackets is removed, and the space/punctuation
    collapse and leading-punctuation rule run. So "aula às {time} no {club}." reads
    "aula às 19:00." Accepted by every template (rule 3a); no built-in default uses it except the two removal
    notices (rule 24, PAD-928), and a coach's saved templates are not rewritten (rule 10).
23. **The editor offers both (PAD-836; numbering unconfirmed).** The web settings editor offers
    `{duration}` and `{club}` among the insert-placeholder badges under every field it edits (rule
    3a), and its help table (rule 19) lists them with their meaning, "Duração da aula" / "Class
    duration" and "Clube" / "Club", and the server's example from `template_preview_examples`
    (a sample class of 60 minutes, so "60 min", and a sample club name). Web only: iOS has no
    template editor (Notes; Open question Q1).
24. **Two removal notices (PAD-928; numbering unconfirmed).** Two keys join both default dicts
    (`DEFAULT_MESSAGE_TEMPLATES`, `DEFAULT_MESSAGE_TEMPLATES_PT`) and the `MessageTemplates` type (optional,
    as `added_to_class`, so older configs fall back to the default):

    | Key | Sent when | pt | en |
    |---|---|---|---|
    | `removed_from_class` | a coach takes a student off one date (`classes.instance-enrollment` rule 11a) | `Olá {name}, foste removido da aula de {weekday}, {date}, às {time} ({club}). Qualquer dúvida, fala com o teu treinador.` | `Hi {name}, you've been removed from the class on {weekday}, {date}, at {time} ({club}). If you have any questions, talk to your coach.` |
    | `removed_from_series` | a coach takes a student off a recurring class's roster from a date on (`classes.enrollment` rule 4) | `Olá {name}, foste removido da turma de {weekday} às {time} ({club}) e já não estás inscrito nas próximas aulas. Qualquer dúvida, fala com o teu treinador.` | `Hi {name}, you've been removed from the {weekday} {time} class ({club}) and are no longer booked for its upcoming classes. If you have any questions, talk to your coach.` |

    Neither default names the level (rule 20). An empty `{club}` leaves "()" behind, which rule 22 (as
    rule 14) removes, so the sentence reads "… às 19:00. Qualquer dúvida, …". Both are rendered in the
    coach's locale (rules 6, 11) through rule 3a's one set of values; rules 5, 8, 9 and 10 hold for them.
    The web editor lists both in a group of their own, "Removido de uma aula" / "Removed from a class"
    (`template-group-removedFromClass`), after "Adicionado a uma aula", with every placeholder badge (rule 3a)
    and the live preview (rule 19). Labels: "Removido de uma aula" / "Removed from one class" and "Removido
    da turma" / "Removed from the class group"; descriptions: "Enviada quando retiras um aluno de uma data
    de uma aula." / "Sent when you take a student off one date of a class." and "Enviada quando retiras um
    aluno de uma aula fixa, a partir de uma data." / "Sent when you take a student off a recurring class
    from a date on.". iOS has no editor (Notes).

25. **`{reason}` is the coach's cancellation reason; empty, its sentence goes whole (PAD-840; numbering
    unconfirmed).** It is filled only in `class_cancelled`, with the reason the coach chose to send
    (`classes.delete` rules 9-10); in that template when no reason is sent, and in every other template,
    it is empty. It sits outside rule 3a's shared set, like `{side}` (rule 16). The reason is put in
    last and verbatim: braces in it are not placeholders, and rule 7's connector removal does not touch
    it. An empty `{reason}` removes the whole sentence that holds it, from the end of the sentence before
    it (`.`, `!`, `?`, a line break, or the start of the message) to its own sentence end inclusive, so
    "Motivo indicado pelo professor: {reason}." never renders as "Motivo indicado pelo professor: ." and
    no empty slot is left (a `.`, `!` or `?` ends a sentence only before a space or the end of the text). A
    coach's text that this leaves with nothing renders as the default instead: the student is always
    told. A reason that ends on `.`, `!` or `?` replaces the template's full stop right
    after `{reason}` (never ".."). Rules 5 and 9 hold: no raw `{reason}` token is ever sent.
26. **`class_cancelled` names the reason and is in the editor (PAD-840; numbering unconfirmed).** Its
    defaults become:

    | Locale | Text |
    |---|---|
    | pt | `Olá {name}, a tua aula de {weekday} às {time} foi cancelada. Motivo indicado pelo professor: {reason}. Pedimos desculpa pelo incómodo!` |
    | en | `Hi {name}, your class on {weekday} at {time} has been cancelled. Reason given by your coach: {reason}. Sorry for the inconvenience!` |

    With no reason sent they render exactly as today's defaults (rule 25). The web editor saves the
    whole resolved set of templates, so a coach who ever saved holds today's `class_cancelled` default
    as stored text. A stored `class_cancelled` exactly equal to the default before this rule, in either
    locale, is read as the new default of that locale, wherever templates are read (the message, the
    preview and the editor); any other stored text is used as saved, and nothing stored is rewritten. Not a data
    migration as PAD-830's (-28): the previous release does not know `{reason}` and would send it raw to
    students while a deploy rolls, or after a rollback (lead, 25 Nov 2026). The web editor lists it in a group of
    its own, "Aula cancelada" / "Class cancelled" (`template-group-classCancelled`), after "Removido de
    uma aula", label "Aula cancelada" / "Class cancelled", description "Enviada aos alunos inscritos
    quando cancelas uma aula." / "Sent to the enrolled students when you cancel a class.", with every
    placeholder badge of rule 3a plus a `{reason}` badge, "Motivo do cancelamento" / "Cancellation
    reason", offered under this key only; the live preview (rule 19) uses the example reason "Chuva
    forte" / "Heavy rain" from `template_preview_examples`, and only for this key (the editor sends the
    key): a `{reason}` typed into another template previews as it is sent, its sentence gone. iOS has no editor (Notes).

27. **The approved Portuguese texts are the built-ins (PAD-815; owner, 26 Nov 2026: "815 approve as
    they are", then "code, leave").** The reference coach's texts become the Portuguese built-in
    defaults (`DEFAULT_MESSAGE_TEMPLATES_PT`) for ten keys, byte for byte ("Toop!" is intended):

    | Key | pt built-in |
    |---|---|
    | `invite` | `Olá {name}, abriu uma vaga {day} {date} às {time}. Queres vir?` |
    | `confirm` | `Toop! Contamos contigo. Até {day}! 🎾` |
    | `decline` | `Tranquilo, fica para a próxima!` |
    | `reminder` | `Olá {name}, só para lembrar que tens aula {day} às {time}. Contamos contigo?` |
    | `reminder_followup` | `Consegues vir {day}?` |
    | `reminder_confirmed` | `Confirmado!` |
    | `reminder_declined` | `Vale, então não conto contigo {day}.` |
    | `waiting_list_offer` | `Esta vaga foi preenchida, mas podemos pôr-te na lista de espera e avisar-te se abrir outra. Queres?` |
    | `waiting_list_invite` | `Olá {name}, estás na lista de espera da aula de {day} às {time}{side} e abriu uma vaga. Consegues vir?` |
    | `added_to_class` | `Olá {name}, adicionei-te a {class}{when}. Obrigado! 🎾` |

    The other Portuguese keys and every English key are unchanged ("leave": an English coach keeps
    the English built-ins). The change is in code only: a coach with no stored text for a key, new
    or existing, reads the new built-in; no migration and no read-time mapping of the old texts
    (unlike rule 26), so a stored text, a copy of an old default included, is used as saved and
    nothing stored is rewritten (rules 10, 20). Every path that sends these keys renders them with
    rule 3a's values, which always carry `{day}` and `{date}`.
28. **`waiting_list_confirm` is in the editor (PAD-940; numbering unconfirmed).** The confirmation a
    student gets after saying yes to the waiting-list offer was never in the web editor, so a coach could
    neither see nor translate a stored copy of it, and the editor's save of the whole resolved set
    (rule 26) kept that copy. It joins "Lista de espera" / "Waiting list" right after
    `waiting_list_offer`, label "Confirmação da lista de espera" / "Waiting-list confirmation",
    description "Enviada quando um aluno aceita entrar na lista de espera depois da oferta." / "Sent when a
    student agrees to join the waiting list after the offer.", with rule 3a's badges like the others.
    Web only: iOS has no template editor (Notes, PAD-430); the text itself reaches iOS unchanged.
29. **A stored copy of a retired `waiting_list_confirm` built-in reads as today's, in the coach's locale
    (PAD-940; numbering unconfirmed; built under the lead's assumption, Open questions).** A stored
    `waiting_list_confirm` that is byte for byte one of its retired built-ins, "You're on the waiting
    list! We'll let you know if a spot opens." or "Estás na lista de espera! Avisamos-te se abrir uma
    vaga." (both before PAD-678), reads as today's built-in **of the coach's locale**, wherever templates
    are read (the message, the preview and the editor), like rule 26. Any other stored text is used as
    saved, and nothing stored is rewritten. This is not rule 27's case: rule 27 keeps the stored copies
    of the ten keys a coach could edit, and a copy there may be the coach's choice; `waiting_list_confirm`
    was not editable before rule 28, so a stored copy is only the editor's save of the whole resolved set
    (rule 26), never a choice, and it was saved in whichever language the defaults were then (before
    PAD-39 there were only English ones).
30. **A student with no name is greeted without one in Portuguese (PAD-940; numbering unconfirmed).**
    `{name}` for a student whose account has no name renders "there" in `en` (as before) and is empty in
    `pt`, where the English word was sent before; rule 7's collapse then reads "Olá {name}, abriu" as
    "Olá, abriu".
31. **Every template key has a built-in in every app language (PAD-940; numbering unconfirmed).** The
    app's languages are `pt` and `en` (`user_service.SUPPORTED_LANGUAGES`). `DEFAULT_MESSAGE_TEMPLATES_PT`
    and `DEFAULT_MESSAGE_TEMPLATES` hold the same keys, each a non-blank text, and every key a sending
    path resolves is one of them. A key added to one dict only, or left empty, fails the build's tests.

### Acceptance Criteria

#### NOTIFICATIONS-MESSAGE-TEMPLATES-1: A placeholder works in any template (rule 3a, PAD-670)
- **Given** a pt coach whose `reminder_confirmed` text is "Obrigado {name}, até {day} às {time} no {court}!"
  and a class tomorrow at 18:00 on court "Campo 2"
- **When** student Ana answers "Vou" to the reminder
- **Then** the confirmation she receives reads "Obrigado Ana, até amanhã às 18:00 no Campo 2!"
- **And** the same holds for `confirm`, `decline`, `spot_filled`, `reminder_declined`,
  `waiting_list_offer` and `waiting_list_confirm`: none sends a raw `{…}` token

#### NOTIFICATIONS-MESSAGE-TEMPLATES-2: The editor offers every placeholder in every field (rule 3a)
- **Given** a coach on Settings → Message templates (web)
- **When** they open the `reminder_declined` field
- **Then** the placeholder badges are there and inserting `{day}` shows a preview reading "amanhã"

#### NOTIFICATIONS-MESSAGE-TEMPLATES-3: `{day}` reads like a person would (rule 18)
- **Given** a Wednesday, 10:00 on the club clock
- **When** an invite for a class on Thursday renders `"Abriu uma vaga para {day} às {time}!"` for a pt coach
- **Then** it reads "Abriu uma vaga para amanhã às 18:00!"; a Saturday class reads "este sábado", the
  next Monday "na próxima segunda-feira" (and "A aula é {day}" reads "A aula é na próxima
  segunda-feira"), a class two weeks on "dia 19/10"
- **And** the same Thursday class rendered at 00:30 on Thursday reads "hoje"

#### NOTIFICATIONS-MESSAGE-TEMPLATES-4: The editor explains and previews (rule 19)
- **Given** a coach on Settings → Message templates (web)
- **When** the page opens and they type "vaga para {day}, {name}" into the invite template
- **Then** the help lists every field with its meaning and the server's example ({day} → "amanhã")
- **And** the preview under the invite reads "vaga para amanhã, Ana"

#### NOTIFICATIONS-MESSAGE-TEMPLATES-5: Declining a reminder with a blank template still sends the default confirmation
- **Given** a coach whose `message_templates` has `reminder_declined` saved as an empty string (or whitespace only), and an enrolled player with a pending reminder for an upcoming class
- **When** the player responds "no" (not coming)
- **Then** the automatic confirmation message sent back to the player is the built-in default for the coach's locale (e.g. pt, for a class tomorrow → "Vale, então não conto contigo amanhã.")
- **And** no message with empty or whitespace-only text is ever created

#### NOTIFICATIONS-MESSAGE-TEMPLATES-6: Blank templates fall back for every message type
- **Given** a coach whose `message_templates` has *all* keys saved as empty strings
- **When** any template-driven automatic message is sent (invite, confirm, decline, spot_filled for a join request closed by a full class, reminder, reminder_followup, reminder_confirmed, reminder_declined, waiting_list_offer, waiting_list_confirm, waiting_list_invite)
- **Then** each message body is the built-in default for that key in the coach's locale, never blank

#### NOTIFICATIONS-MESSAGE-TEMPLATES-7: Weekday and level render in the coach locale with no artifacts
- **Given** a coach whose `language` is `pt` and whose reminder template is `"Olá {name}, tens aula de {level} esta {weekday} às {time}. Vens?"`, and a class instance on a Wednesday with no assigned level
- **When** a reminder is sent to an enrolled player
- **Then** the rendered message reads "esta quarta-feira" (Portuguese weekday, via Flask-Babel), not "esta Wednesday"
- **And** the `{level}` slot renders empty, so the message never contains the literal word "this"
- **And** the connector goes with it: the text reads "tens aula esta quarta-feira", never "aula de esta" (PAD-346)
- **And** no raw placeholder token remains in the delivered text

#### NOTIFICATIONS-MESSAGE-TEMPLATES-8: Class type, day/month and court render in a custom template
- **Given** a coach whose `language` is `pt`, whose invite template is `"Olá {name}, abriu uma vaga numa aula {type} no dia {date} às {time} no {court}."`, and a private class starting 2027-02-23 19:00 on court "Campo 2"
- **When** the engine invites a student named "Ana Silva"
- **Then** the message reads "Olá Ana, abriu uma vaga numa aula privada no dia 23/02 às 19:00 no Campo 2."
- **And** with an `en` coach and an academy class the `{type}` slot reads "academy"

#### NOTIFICATIONS-MESSAGE-TEMPLATES-9: A class without a court leaves no broken text
- **Given** the same template and an academy class with no court
- **When** the engine invites the student
- **Then** the message reads "Olá Ana, abriu uma vaga numa aula academia no dia 23/02 às 19:00." — no "no" left dangling and no space before the full stop
- **And** a template `"Aula {type} ({court})"` renders "Aula academia" with no empty brackets

#### NOTIFICATIONS-MESSAGE-TEMPLATES-10: The settings editor offers the new placeholders
- **Given** a coach on the web settings page, Message templates section
- **When** they open the invite, reminder, reminder follow-up or waiting-list invitation template
- **Then** the placeholder hints list `{type}`, `{date}` and `{court}` besides `{name}`, `{level}`, `{weekday}` and `{time}`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-11: A waiting-list join tells the coach the day, not only the weekday (rule 17, PAD-519)
- **Given** a `pt` coach Ana with a full academy class "Sábado 18h" occurring Saturday 2027-04-10 at 18:00, and an eligible student Carla Santos
- **When** Carla joins that occurrence's waiting list
- **Then** Ana's conversation with Carla gains the message "Carla Santos entrou na lista de espera de Sábado 18h no dia 10/04 (sábado) às 18:00."
- **And** with an `en` coach the text reads "Carla Santos joined the waiting list for Sábado 18h on 10/04 (Saturday) at 18:00."

#### NOTIFICATIONS-MESSAGE-TEMPLATES-12: A join request and its decision name the day the same way (rule 17)
- **Given** the same class and a pending join request from Carla
- **When** Ana refuses it
- **Then** Carla's message reads "Não ficaste inscrito/a em Sábado 18h no sábado, 10/04, às 18:00: o treinador não aceitou o pedido desta vez." (PAD-678: the weekday-first form, `classes.join-requests` rule 19a)

#### NOTIFICATIONS-MESSAGE-TEMPLATES-13: Adding a student to a whole series stays undated (rule 17)
- **Given** a `pt` coach whose `added_to_class` template is the default, and a weekly series "Segunda 10h" starting Monday 2027-04-12 10:00
- **When** the coach adds Carla to the series
- **Then** the message reads "Olá Carla, adicionei-te a Segunda 10h na segunda-feira às 10:00. Obrigado! 🎾" — no `dd/mm`
- **And** when the coach adds her to the single occurrence of 2027-04-19 instead, it reads "… adicionei-te a Segunda 10h no dia 19/04 (segunda-feira) às 10:00. …"

#### NOTIFICATIONS-MESSAGE-TEMPLATES-14: A spot going to someone else sends no "spot filled" message (rule 15, PAD-501)
- **Given** a coach whose `spot_filled` text is "Desculpa já não tenho vaga! Se abrir outra aviso-te", and a class with one open spot offered to students A and B
- **When** A takes the spot, B then answers "yes", and a third student's come-back to the now-full class is refused
- **Then** no chat message with that text is created for B or the third student
- **And** B's invitation shows "Vaga preenchida", B's "yes" is answered `spot_filled_waiting_list_offered` and no waiting-list offer message is sent (PAD-621), and the come-back is answered `spot_filled`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-15: A join request closed by a full class still gets the message (rule 15)
- **Given** the same coach and a pending join request from student C for that class
- **When** the class fills
- **Then** C's request is `superseded` and C receives the `spot_filled` text once

#### NOTIFICATIONS-MESSAGE-TEMPLATES-16: A stored text wins, anything missing or blank resolves to the coach's default, and nothing blank is sent (rules 2, 8, 9, 10)
- **Given** a coach who stored a text for one template and nothing, or only spaces, for the others
- **When** the templates are resolved
- **Then** the stored text is used for its key, and every other key, one added after the coach last saved included, resolves to the default in the coach's language; every message type has a default
- **And** the settings read answers the resolved texts, never a blank one, and leaves what is stored as it was
- **And** a stored value that is not a set of templates resolves to the defaults; a key with no default resolves to nothing; a key of the coach's own is kept
- **And** the reminder and its follow-up reach the student in the coach's own texts
- **And** a message whose text is blank is not created, while one with text is
test: `backend/padel_app/tests/test_pad330_the_student_is_told.py` › `test_a_coach_whose_templates_predate_the_key_still_gets_text` (+25 more)

#### NOTIFICATIONS-MESSAGE-TEMPLATES-17: The three new keys resolve in both locales, fully substituted (new-engine section N1, N2, N4)
- **Given** a coach with no stored texts, a `pt` and an `en` student, a {left, right} student told their side and a coach with a right spot nobody is left to invite for
- **When** `waiting_list_added`, `side_moved` and `coach_no_candidate` are rendered for a new-engine session
- **Then** each is the locale's default with no raw placeholder left, `{sideName}` reads "direito" / "right" in `side_moved`, `{count}` the uncovered count in `coach_no_candidate`, and `{sideName}` and `{count}` render "" in any other template
test: `backend/padel_app/tests/test_pad920_engine_templates.py` › `test_the_new_engine_keys_resolve_fully_in_both_locales`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-18: A coach's own text for a new key wins, and the sorry uses waiting_list_offer's (new-engine section N1, N4)
- **Given** a coach with a stored `waiting_list_added` text, a blank stored `side_moved` and a stored `waiting_list_offer`
- **When** the engine's `added`, `side_moved` and `sorry` messages are rendered
- **Then** `waiting_list_added` is the coach's text, `side_moved` the default, and `sorry` the coach's `waiting_list_offer` text
test: `backend/padel_app/tests/test_pad920_engine_templates.py` › `test_a_coachs_text_wins_and_sorry_uses_waiting_list_offer`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-19: The web editor lists the two editable new keys in their groups (new-engine section N3)
- **Given** a coach on web Settings → message templates
- **Then** `template-row-waiting_list_added` in "Lista de espera" after `waiting_list_invite`, `template-row-side_moved` in "Adicionado a uma aula", each with its label and description, `side_moved`'s variable chips include `{sideName}`, `waiting_list_added`'s include `{side}`, and there is no `template-row-coach_no_candidate`
test: `frontend/apps/web/src/components/settings/MessageTemplatesSection.test.tsx` › `lists the new engine's editable templates in their groups`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-20: No default names the class level; a coach's own `{level}` still renders (rule 20, PAD-830)
- **Given** a class with level "6-" on a Wednesday at 10:00 and a student Ana
- **When** each of `invite`, `reminder`, `reminder_followup`, `waiting_list_invite`, `class_cancelled`, `waiting_list_added` and `side_moved` is rendered from the default, in `pt` and in `en`
- **Then** no default text contains `{level}` and no rendered message contains "6-"
- **And** for a coach whose stored text for that key contains `{level}`, the message contains "6-", and the stored templates are left as saved
test: `backend/padel_app/tests/test_pad830_no_level_in_defaults.py` › `test_no_default_shows_the_class_level`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-28: A saved text identical to an old default follows the new default; any other text is kept (rule 20, PAD-830)
- **Given** coaches whose stored `message_templates` hold, for a key, the full text of the default that carried `{level}` before PAD-830: one in Portuguese, one in English; one whose text differs from it by a single character; one with a text of their own
- **When** the PAD-830 data migration upgrades
- **Then** each exact match, per key and per locale, is replaced by that key's PAD-830 default in that locale (for Portuguese `invite`, `reminder`, `reminder_followup` and `waiting_list_invite` the built-in has since become PAD-815's text, rule 27; the migration's text is not rewritten again)
- **And** the near-miss and the text of their own are left exactly as saved, and so are the keys the coach never saved
- **And** running the upgrade again changes nothing, and the downgrade puts the old text back where the stored text is the new default
test: `backend/padel_app/tests/test_pad830_template_migration.py` › `test_exact_old_defaults_follow_the_new_default`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-21: `{duration}` is the occurrence's length in minutes (rule 21, PAD-836)
- **Given** a `pt` coach whose invite text is "Aula de {duration} às {time}." and occurrences 18:00–19:00, 18:00–19:30 and 18:00–19:15 of one series whose lesson runs 18:00–19:00
- **When** the engine invites a student to each occurrence
- **Then** the messages read "Aula de 60 min às 18:00.", "Aula de 90 min às 18:00." and "Aula de 75 min às 18:00.": the occurrence's own times, not the lesson's
- **And** an `added_to_class` on the whole series renders the lesson's 60 min
test: `backend/padel_app/tests/test_pad836_duration_and_club.py` › `test_duration_is_the_occurrence_length_in_minutes`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-22: The unit is `min` in both locales (rule 21)
- **Given** a 90-minute class and the template "{duration}"
- **When** it renders for a `pt` coach and for an `en` coach
- **Then** both read "90 min", and neither contains "h"
test: `backend/padel_app/tests/test_pad836_duration_and_club.py` › `test_duration_unit_is_min_in_pt_and_en`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-23: `{club}` is the class's club, an occurrence's from its lesson (rule 22)
- **Given** a coach whose reminder text is "Lembrete: {weekday} às {time} no {club}." and an occurrence of a lesson at club "Padel Norte"
- **When** the reminder is sent to an enrolled student
- **Then** the message ends "às 18:00 no Padel Norte."
test: `backend/padel_app/tests/test_pad836_duration_and_club.py` › `test_club_is_the_lessons_club`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-24: An empty `{club}` or `{duration}` leaves no broken text (rules 21, 22)
- **Given** the values a class with no club name and no valid end would give (`club=""`, `duration=""`)
- **When** "aula às {time} no {club}." and "Aula ({club})" and "aula de {duration} às {time}" render
- **Then** they read "aula às 19:00.", "Aula" and "aula às 19:00", with no raw token, no dangling connector and no space before punctuation
test: `backend/padel_app/tests/test_pad836_duration_and_club.py` › `test_empty_club_and_duration_take_their_connector`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-25: Both work in every template; no default uses `{duration}`, only the removal notices use `{club}`; saved texts stay (rules 3a, 21, 22, 24)
- **Given** a coach whose stored text for every template key, `added_to_class` and `added_to_class_coming` included, is "{duration} {club}"
- **When** each message is rendered for a 60-minute class at "Padel Norte"
- **Then** each reads "60 min Padel Norte"
- **And** no default text in either locale contains `{duration}`; only `removed_from_class` and `removed_from_series` (rule 24) contain `{club}`; and the coach's stored templates are unchanged
test: `backend/padel_app/tests/test_pad836_duration_and_club.py` › `test_both_render_in_every_template_and_no_default_uses_them`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-26: The preview's examples carry both (rules 19, 23)
- **Given** `POST /api/app/notify/template_preview` from a `pt` coach
- **When** the template is "{duration} no {club}"
- **Then** the examples carry `duration` "60 min" and a non-empty `club`, and the preview is the template rendered with them by `_format_template`
test: `backend/padel_app/tests/test_pad836_duration_and_club.py` › `test_preview_examples_carry_duration_and_club`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-27: The web editor offers both fields with their examples (rule 23)
- **Given** a coach on web Settings → message templates
- **When** the section renders
- **Then** every field's placeholder badges include `{duration}` and `{club}`, and the help table has a row for each with the meaning ("Duração da aula", "Clube") and the server's example
test: `frontend/apps/web/src/components/settings/MessageTemplatesSection.test.tsx` › `offers {duration} and {club} with their examples (PAD-836)`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-29: The two removal defaults render whole in both locales (rule 24, PAD-928)
- **Given** a pt coach and an en coach, an occurrence on Friday 21/11 at 19:00 at club "Padel Norte", and the same class with no club name
- **When** `removed_from_class` and `removed_from_series` are rendered from the defaults for student "Rita Silva"
- **Then** pt reads "Olá Rita, foste removido da aula de sexta-feira, 21/11, às 19:00 (Padel Norte). Qualquer dúvida, fala com o teu treinador." and the series text names "turma de sexta-feira às 19:00 (Padel Norte)"; en reads the en texts of rule 24
- **And** with no club name neither contains "()" nor any `{`, and no default contains `{level}`
test: `backend/padel_app/tests/test_pad928_removed_from_class.py` › `test_the_removal_defaults_render_whole_in_both_locales`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-30: A coach's own removal text wins; a blank one falls back (rules 8–10, 24)
- **Given** a coach who saved "Saíste da aula de {day} às {time}." for `removed_from_class` and a blank `removed_from_series`
- **When** each is sent
- **Then** the first uses the coach's text with `{day}` filled, the second the default in the coach's locale, and `GET /api/app/notify/config` returns both keys non-blank while the stored blank stays blank
test: `backend/padel_app/tests/test_pad928_removed_from_class.py` › `test_a_coachs_removal_text_wins_and_a_blank_falls_back`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-31: The web editor lists both removal notices in their own group (rule 24)
- **Given** a coach on web Settings → message templates
- **When** the section renders
- **Then** `template-group-removedFromClass` holds `removed_from_class` then `removed_from_series` with their labels and descriptions, each with every placeholder badge, and saving one sends it in `message_templates`
test: `frontend/apps/web/src/components/settings/MessageTemplatesSection.test.tsx` › `lists the two removal notices in their own group (PAD-928)`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-32: The new cancellation defaults read whole with a reason and without (rules 25, 26, PAD-840)
- **Given** a class on Wednesday at 19:00 and a student Ana
- **When** `class_cancelled` is rendered from the default in `pt` and `en`, with the reason "Chuva forte" sent, then with no reason
- **Then** the pt text with the reason reads "Olá Ana, a tua aula de quarta-feira às 19:00 foi cancelada. Motivo indicado pelo professor: Chuva forte. Pedimos desculpa pelo incómodo!"
- **And** without it, in each locale, the text is exactly today's default rendered for that class, with no "Motivo", "Reason", ":" slot or double space
test: `backend/padel_app/tests/test_pad840_cancel_reason.py` › `test_the_default_reads_whole_with_and_without_a_reason`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-33: The reason goes in verbatim, with one full stop (rule 25)
- **Given** the reasons "Avaria no campo {court}!" and "Chuva."
- **When** each is sent in `class_cancelled`
- **Then** the first appears as typed, braces included, ending "… {court}! Pedimos desculpa…", and the second ends "Chuva. Pedimos…", never "Chuva.."
- **And** in any other template a stray `{reason}` renders as nothing, its sentence gone
test: `backend/padel_app/tests/test_pad840_cancel_reason.py` › `test_the_reason_is_verbatim_with_one_stop` (+1 more)

#### NOTIFICATIONS-MESSAGE-TEMPLATES-34: A stored copy of the earlier cancellation default reads as the new one (rule 26)
- **Given** coaches whose stored `class_cancelled` is the earlier default in pt, in en, the same with one character changed, and a text of their own
- **When** their templates are read
- **Then** the two exact copies read as the new default in their own locale, and the other two as saved
- **And** nothing stored is rewritten
test: `backend/padel_app/tests/test_pad840_cancel_reason.py` › `test_a_stored_copy_of_the_earlier_default_reads_as_the_new_one`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-35: The web editor lists the cancellation notice with its reason badge (rule 26)
- **Given** a coach on web Settings → message templates
- **When** they open "Aula cancelada"
- **Then** `class_cancelled` is there with its label, description and the `{reason}` badge, and no other key offers `{reason}`
- **And** the preview shows the example reason, and a `{reason}` typed under another key does not
test: `frontend/apps/web/src/components/settings/MessageTemplatesSection.test.tsx` › `[NOTIFICATIONS-MESSAGE-TEMPLATES-35] the cancellation notice is editable with its reason badge`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-36: A cancellation text is never left empty (rule 25)
- **Given** a coach whose `class_cancelled` is the one sentence "Aula cancelada: {reason}"
- **When** a class is cancelled with no reason sent, then with "Chuva"
- **Then** the first message is the default text without its reason sentence, and the second "Aula cancelada: Chuva"
test: `backend/padel_app/tests/test_pad840_cancel_reason.py` › `test_a_text_left_empty_falls_back_to_the_default`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-37: The approved Portuguese texts are the built-ins; a stored text is not rewritten (rule 27, PAD-815)
- **Given** the built-in templates, and a `pt` coach whose stored `message_templates` hold the earlier `reminder` built-in ("Olá {name}, lembrete: tens a aula esta {weekday} às {time}. Vens?") and nothing for `reminder_declined`
- **When** the defaults and that coach's templates are read
- **Then** the ten Portuguese built-ins of rule 27 equal the approved texts byte for byte, and the other Portuguese keys and every English key are as before
- **And** the coach's `reminder` reads as stored, `reminder_declined` resolves to the new built-in, and the stored JSON is unchanged
test: `backend/padel_app/tests/test_pad815_approved_pt_texts.py` › `test_the_approved_pt_texts_are_the_built_ins_and_a_stored_text_is_kept`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-38: The web editor lists the waiting-list confirmation after the offer (rule 28, PAD-940)
- **Given** a coach on web Settings → message templates
- **When** they open "Lista de espera"
- **Then** `template-row-waiting_list_confirm` is there right after `template-row-waiting_list_offer`, with its label and description, and saving sends the edited text under `waiting_list_confirm`
test: `frontend/apps/web/src/components/settings/MessageTemplatesSection.test.tsx` › `[NOTIFICATIONS-MESSAGE-TEMPLATES-38] the waiting-list confirmation is editable after the offer`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-39: The waiting-list confirmation goes out in the coach's language (rules 11, 28, PAD-940)
- **Given** a coach on the new engine with no stored `waiting_list_confirm`, once `pt` and once `en`, and a student invited to a place that is filled before they answer
- **When** the student says yes, gets the waiting-list offer, and says yes to it
- **Then** the offer and the confirmation are each the built-in of the coach's language, and no message in that conversation is in the other language
test: `backend/padel_app/tests/test_pad940_message_language.py` › `test_the_waiting_list_flow_speaks_the_coachs_language`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-42: A stored copy of a retired waiting-list confirmation reads in the coach's language (rule 29, PAD-940)
- **Given** a `pt` coach storing the retired English built-in of `waiting_list_confirm`, an `en` coach storing the retired Portuguese one, and a `pt` coach storing a text of their own (one character off the retired one)
- **When** their templates are read, the settings are fetched, a preview is rendered, and a student of each says yes to the waiting-list offer
- **Then** the first two read and send today's built-in of their own locale, the third sends their text as saved
- **And** nothing stored is rewritten
test: `backend/padel_app/tests/test_pad940_message_language.py` › `test_a_stored_retired_confirmation_reads_in_the_coachs_language`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-40: A nameless student is not called "there" in Portuguese (rule 30, PAD-940)
- **Given** a student whose account has no name
- **When** `invite` is rendered from the built-in in `pt` and in `en`
- **Then** the `pt` text starts "Olá, abriu uma vaga" and the `en` text starts "Hey there,"
test: `backend/padel_app/tests/test_pad940_message_language.py` › `test_a_nameless_student_is_not_called_there_in_portuguese`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-41: Every template key has a built-in in every app language (rule 31, PAD-940)
- **Given** the two default dicts and the app's languages
- **When** the key sets are compared and every key is resolved for a coach with no stored texts in each language
- **Then** both dicts hold the same keys, every text is non-blank, every app language has a dict, and every key the backend resolves by name is in them
test: `backend/padel_app/tests/test_pad940_message_language.py` › `test_every_template_key_has_a_built_in_in_every_language`

#### NOTIFICATIONS-MESSAGE-TEMPLATES-43: Two days on names the weekday, never "depois de amanhã" (rule 18, PAD-939)
- **Given** a send on Sunday 22/11 at 19:00 on the club clock
- **When** `{day}` renders for a class on that Sunday, on Monday 23/11 and on Tuesday 24/11, in `pt` and in `en`, and a Wednesday send renders it for that Friday
- **Then** they read "hoje" / "today", "amanhã" / "tomorrow", "esta terça-feira" / "this Tuesday", and "esta sexta-feira" / "this Friday"
- **And** a class two days on from each of the seven send weekdays never reads "depois de amanhã", "the day after tomorrow", "próxima"/"próximo" or "next"
- **And** no class, at any distance, renders "depois de amanhã" or "the day after tomorrow", and the coach's `invite` built-in for the Tuesday class reads "Olá Ana, abriu uma vaga esta terça-feira 24/11 às 09:00. Queres vir?"
test: `backend/padel_app/tests/test_pad549_smart_day.py` › `test_two_days_on_names_the_weekday`

### Today (PAD-836)
- Placeholder values: `backend/padel_app/services/message_text.py` `template_variables` (the one set, rule 3a)
  plus `class_placeholders` (`{type}`, `{date}`, `{court}`, `{day}`). No duration or club value exists.
- Empty-value handling: `_format_template` in the same file; `{court}` alone uses
  `_EMPTY_COURT_CONNECTORS` (genitives + locatives), every other key `_EMPTY_PLACEHOLDER_CONNECTORS`.
- Times: `LessonInstance.start_datetime` / `end_datetime` (both NOT NULL, `models/lesson_instances.py:38-39`);
  `Lesson.start_datetime` / `end_datetime` (first occurrence's times). Club: `Lesson.club_id` NOT NULL
  (`models/lessons.py:60`, PAD-591) and `Club.name` NOT NULL, so an empty `{club}` is reachable only for a
  source with no lesson (none today) or a blank name; the empty rule is still needed and tested at the formatter.
- Preview: `template_preview_examples` / `render_template_preview` (same file), served by
  `POST /api/app/notify/template_preview` (`modules/notification_engine_api.py`).
- Web: `frontend/apps/web/src/components/settings/MessageTemplatesSection.tsx` `CLASS_VARIABLES` (badges);
  `TemplateHelp.tsx` `ALL_PLACEHOLDERS` (help rows); copy in `frontend/src/locales/{pt,en}/settings.json`
  `settings.templates.help.fields.*`. iOS: no editor.
- Pinned by: `test_pad670_placeholders_everywhere.py` (`RAW_TEMPLATE`, every key), `test_pad430_template_placeholders.py`,
  `test_pad549_smart_day.py` (preview), `MessageTemplatesSection.test.tsx` (`VOCABULARY` list, line ~203).

### Code to follow (PAD-836)
- `class_placeholders(source, locale)` gains `duration` and `club`: `duration` from the source's own
  `end_datetime - start_datetime` → `f"{minutes} min"` (empty when either is missing or the span is not
  positive); `club` from `(source.lesson if instance else source).club.name`, empty when absent. So
  `template_variables` carries both with no change of its own.
- `_format_template`: `club` joins `court` on `_EMPTY_COURT_CONNECTORS`; `duration` keeps the genitives. No
  other change (brackets, collapse and leading punctuation already run for every key).
- `template_preview_examples`: `duration` "60 min" (sample class 18:00–19:00) and `club` "Padel Norte" in both locales.
- Web: add `{duration}`, `{club}` to `CLASS_VARIABLES` and `ALL_PLACEHOLDERS`; add `help.fields.duration` / `.club`
  in pt and en; update the `VOCABULARY` list in `MessageTemplatesSection.test.tsx`. No iOS change.
- `test_pad670_placeholders_everywhere.py`'s `RAW_TEMPLATE` may add both tokens; not required.

### Waves (PAD-836)
1. -21, -22, -23, -24, -25, -26: backend rendering (`message_text.py`) and `test_pad836_duration_and_club.py`.
2. -27: web editor badges, help rows, locale copy, vitest.
3. The ticket's "print": before/after examples in `docs/plans/messages/pad-836-examples.md` (local).

### Today (PAD-928)
- Defaults: `backend/padel_app/models/notification_config.py` (`DEFAULT_MESSAGE_TEMPLATES` 45-73, `_PT` 75-93); no removal key.
- Rendering: `resolve_message_template` (`notification_config.py:110`), `template_variables` / `_format_template`
  (`services/message_text.py`). The cancellation notice it mirrors: `collect_cancellation_recipients` and
  `notify_students_of_cancellation` (`services/system_messages.py`, about 438-520).
- Web editor: `frontend/apps/web/src/components/settings/MessageTemplatesSection.tsx` (`LABELS` 31-44, `DESCRIPTIONS`,
  `GROUPS` 64-84); `class_cancelled` is not in it. Type: `frontend/packages/types/src/domain.ts:1422-1442`.

### Waves (PAD-928)
1. -29, -30: the two keys in both default dicts and the `MessageTemplates` type; `backend/padel_app/tests/test_pad928_removed_from_class.py`.
2. `classes.instance-enrollment` -36 … -41 and `classes.enrollment` -1 … -3: the sends (their own specs).
3. -31: web editor group, labels, descriptions in pt/en `settings.json`, vitest. No iOS editor.
4. The ticket's "print": `docs/plans/messages/pad-928-examples.md` (local), from the pytest examples.


### Today (PAD-840)
- `class_cancelled` defaults: `models/notification_config.py` (en ~67, pt ~93); rendered once per student
  in `collect_cancellation_recipients` (`services/system_messages.py` ~544) through `_format_template`
  (`services/message_text.py` ~41), which removes empty phrases by their connectors, not by sentence.
- The web editor saves the whole resolved `messageTemplates` (`NotificationsEngineSection.tsx` ~169), so
  stored copies of the default exist; `class_cancelled` is not in `MessageTemplatesSection.tsx`'s `GROUPS`.

### Waves (PAD-840)
1. -32, -33 with `classes.delete` -10 … -15 (`test_pad840_cancel_reason.py`).
2. -34, -36: the read-time default and the empty text.
3. -35: the editor group, badge, pt/en copy, preview example; vitest. No iOS editor.

### Notes
- Secondary outcome: these templates are what a student actually reads when an invitation or
  reminder arrives — see `notifications.coach-fills-vacancies-automatically` and
  `notifications.student-gets-class-reminders`.
- PAD-430 is web-only in the client: iOS has no message-template editor (the templates are edited on
  the web settings page only), so there is no iOS surface to port. The rendering is server-side and
  reaches iOS recipients unchanged.

- **PAD-815 texts: decided, not open (owner, 26 Nov 2026: "815 approve as they are", "code, leave").**
  Rule 27 ships the approved Portuguese texts as built-ins with no migration and no rule-26-style
  read-time mapping of the ten old texts: a coach who saved in the web editor holds stored copies and
  keeps them (rules 10, 20). A read-only prod read at 17:31Z on 26 Nov 2026 found no coach holding a
  stored copy of any old default: coaches 4 and 6 have no stored texts and get the new built-ins,
  coach 8's own texts are kept, and coach 3 is English. Known reading, approved as is: `{day}` in
  "aula de {day}" and "Até {day}!" reads "na próxima …" for a next-week class (rule 18), and
  `invite`'s "{day} {date}" repeats the date for a class past next week ("dia 23/02 23/02").

### Open questions
- **Two days on across the week boundary (PAD-939; lead, 8 Dec 2026: decided, (a)).** Weeks run Monday to
  Sunday, so a Sunday send for a Tuesday class (the reported case) and a Saturday send for a Monday class
  fall in "next week". Taken: (a) the this-week form, "esta terça-feira", the form the field uses for
  the other weekdays, which never says "próxima" for a class two days away. Not taken: (b) dropping the
  two-days case and letting the week rule say "na próxima terça-feira", which reads as a week later;
  (c) the bare weekday "terça-feira" for two days on only, a form the field uses nowhere else.
- Templates for the engine's new kinds (sorry, added, side moved, the coach alert) — Decision (coordinator, owner away, PAD-912, 2026-11-11; the owner can reverse it):
  written in both locales and rendered on web and iOS together; an iOS template editor stays out (the
  PAD-430 reason under Notes).
- The texts of the new kinds — **for the owner's approval**: S proposed them (new-engine section N1, N3,
  PAD-913, 2026-11-12), in the tone of `invite` and `waiting_list_invite`. Until the owner approves,
  PAD-920 builds with the proposed texts and nothing ships to a coach on `new` before the owner has
  read them (the swap's cutover is per coach, `notifications.config` rule 18).
- The alert's key name `coach_no_candidate` and `waiting_list_added` rather than `added` — S's
  (PAD-913, 2026-11-12; the owner can reverse it): rule 11 forbids a name that means another message.
- The `reoffer` template — dropped with the re-offer itself (the owner, 2026-11-12: Codex decision 1 and
  waiting-list answer 4). A sorry student asked again from the waiting list gets `waiting_list_invite`.
- **Q1 (owner, STOP for iOS only; PAD-836).** The ticket asks for the two fields in the editor "na
  web, no iOS e no Android", but PAD-430 recorded that iOS has no template editor (Notes). Options:
  (a) web-only now, rendering reaches iOS recipients unchanged, an iOS editor as its own ticket;
  (b) build an iOS template editor in PAD-836. Lead's recommendation: (a). This spec covers (a)
  only; nothing for an iOS editor is designed here until the owner answers.
- **`{duration}`'s unit follows the coach's locale (PAD-836, messages-m1; the lead can reverse it).**
  The brief said the student's language; rules 6 and 12 render every placeholder in the coach's
  locale because one template is written in one language. `min` is identical in `pt` and `en`, so no
  message differs either way.
- **Removal texts (PAD-928, messages-m3; the owner can reverse them).** The defaults follow the ticket's
  example ("Qualquer dúvida, fala com o teu treinador"), though the message is sent from the coach's own
  account, where `added_to_class` speaks as the coach ("adicionei-te"). Kept as the ticket wrote it; a
  "fala comigo" variant is a one-line change. They name the date with `{weekday}, {date}` rather than
  `{day}`, because "aula de {day}" reads "aula de esta sexta-feira" (rule 18 says `{day}` fits "A aula é {day}").
- **`class_cancelled` is still not editable (PAD-928, messages-m3).** The ticket asks for the removal
  notice to be editable "como as outras"; the cancellation notice it is modelled on has never been in the
  web editor. Not added here (out of the ticket's ask); a candidate for its own ticket.
- **Rule 29 and rule 27 (PAD-940; lead's assumption, 8 Dec 2026, asked upward).** Rule 29 reads rule 27's
  "a stored copy of an old default is used as saved" as the owner's word on the ten PAD-815 keys it lists,
  not on `waiting_list_confirm`, which was never editable. If the owner reads rule 27 wider, rule 29 and
  its code commit come out, and the two coaches' stored English copy becomes a prod data question for the owner.
- **Fixed texts in the student's language (PAD-940; lead, 8 Dec 2026: left as they are, question passed to
  the owner).** Every template follows the coach's locale (rule 11), but three fixed texts follow the
  student's own `users.language`: the class-request answers (`class_request_service._tell_student`), the
  "shared an evaluation" notice (`evaluation_share_service`) and the chat push title (`messaging.push-notifications`
  rule 14, PAD-713's decision). They differ from the rest of the conversation only when a student's
  language differs from the coach's. Unchanged until the owner says otherwise.
- **`class_cancelled` becomes editable (PAD-840, messages-m2).** Rule 26 answers the PAD-928 note above:
  PAD-840 needs the coach to see and shape the text that carries the reason.
