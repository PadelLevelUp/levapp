---
id: classes.full-class-design
status: draft
depends_on: [classes.academy-class-booking, eligibility.open-spot-visibility, calendar.view, notifications.waiting-list]
serves: [P-CLASSES-4]
governed_by: []
---

# classes.full-class-design

### Intent
PAD-673 ("Design lista de espera e waiting list") carries one design file and no text: four phone screens
of a student finding a class and joining its waiting list. This spec compares the design with what is
built, and lists what is left. **It stops for review:** the design is mostly built already; the owner
decides whether the few differences are wanted (open questions).

**Why a separate spec from PAD-669:** PAD-669 is about engine rules (scopes, credits, cap, order, the
eligibility warning), PAD-673 about the student's screens. They share the waiting list and nothing else to
decide, so they are two specs (`notifications.waiting-list-owner-rules` for PAD-669).

### The design (read 10 Dec 2026, rendered in a browser; it names a real coach and club, not copied here)
1. **Calendar, day view (student):** a header line "2 aulas · 1 com vaga · 1 cheia"; each class card with
   time, club, coach, "Todas as quartas", the count (8/16, 16/16), and one action: "Ver aula e pedir vaga"
   on an open class, a "Cheia" tag and "Entrar na waiting list" on a full one.
2. **Class, student view, open class:** "8 vagas livres", 8/16, a "Repete · Quartas · até 31 jul 2027" row,
   "Esta aula está aberta ao teu nível. Pedes a vaga e o treinador confirma.", button "Pedir para entrar",
   and "O <treinador> decide. Recebes a resposta na app."
3. **Class, student view, full class:** "Aula cheia", a "Lista de espera" tag, 16/16, the repeat row,
   "Esta aula está aberta ao teu nível, mas não tem vagas. Na lista de espera, és avisado se sair alguém.",
   button "Entrar na waiting list", and "Se abrir vaga, o <treinador> decide quem entra."
4. **Class, coach view:** 8/16 inscritos, "Faltam 8", level "Por definir", the repeat row, the first three
   students, "Editar", "Convidar para 8 vagas".

### What is built (code and specs on `origin/staging`, read 10 Dec 2026)
| Design | Built | Where |
|---|---|---|
| Full classes shown to the student, with a waiting-list action | **Yes**, for a client that declares `full-classes` (both shells do) | `eligibility.open-spot-visibility` rule 1a; `calendar.view` rule 23 (PAD-664, 14 Oct 2026); `classes.academy-class-booking` rules 3, 6 and 10 |
| Open class → request a place, coach confirms | **Yes** ("Pedir para entrar"; "O treinador foi avisado e vai aceitar ou recusar.") | `classes.academy-class-booking` rule 5; `classes.join-requests` |
| Full class → the student joins the waiting list themselves | **Yes** ("Juntar-me à lista de espera"; "Esta aula está cheia. Podes entrar na lista de espera."; once on it: "Avisamos-te se abrir uma vaga.") | `classes.academy-class-booking` rule 6; web `ClassDetailSheet.tsx` (re-read: `fullHint` and `onHint`); iOS per rule 10, not re-read |
| Full / open state on calendar cards | **Yes** ("Com vaga", "Cheia · lista de espera") | `calendar.view` rule 23 |
| Day header "N aulas · N com vaga · N cheia" | **Not found** in the locale files | — |
| "Repete · <dia> · até <data>" on the student's class view | **Not checked** on the student view (the string "Aula recorrente · até {{date}}" exists) | — |
| Coach view (counts, "Convidar para N vagas") | Exists in its own form; not this ticket's subject | `calendar.event-detail` |

**Two lines of the design's copy are wrong for today's engine, and the built copy is right:**
- "Se abrir vaga, o treinador decide quem entra." Since 25 Nov every coach is on the new engine, which
  invites the waiting list automatically in its tier order (`notifications.engine-tiers` rule 5), and can
  place a student straight from it where the coach allows (`notifications.engine-settings` rule 3). The coach
  does not pick. The built "Avisamos-te se abrir uma vaga." is true.
- "Entrar na waiting list" mixes English into Portuguese; the built "Juntar-me à lista de espera" does not.

### Prod numbers (read-only, 10 Dec 2026 00:53 UTC; counts only)
From the switch to the new engine (25 Nov 2026 19:02 UTC) to the read: **34 waiting-list joins by the
students themselves** (26 students, 2 coaches; last one 9 Dec 19:02 UTC), against 3 coach adds for one class
and 15 rows from coaches' series entries. The built flow is the main way onto a waiting list.
```sql
select coalesce(added_by,'-'), standing_entry_id is not null, count(*), count(distinct player_id), count(distinct coach_id)
from waiting_list_entries where joined_at >= '2026-11-25 19:02' group by 1, 2;
```

### Options
- **A. Close PAD-673 as built by PAD-358 and PAD-664 (recommended).** The flow is there on both shells and
  used weekly; the two copy differences are the design's errors.
- **B. A + the day header line** ("2 aulas · 1 com vaga · 1 cheia") on the student's day view, web and iOS
  together. Small; a nice-to-have.
- **C. Rebuild the screens to match the design's layout.** Not recommended: same function, new risk.

### Rules
1. **The built copy stays.** The student is told they will be notified when a place opens, never that the
   coach decides who enters, while the engine invites the list automatically.
2. **Nothing is built until the owner answers open question 1.**

### Acceptance criteria
None yet: option A builds nothing, and option B gets its criterion once chosen.

### Open questions (for the owner; a recommended answer each)
1. **Close PAD-673 as built, or add the day header line (B)?** Recommended: close (A); B only if you miss the
   line in daily use.
2. **Is the "Repete · até <data>" row wanted on the student's class view?** Not checked whether it shows
   today; recommended: check it in the browser in the same pass as B, if B is chosen.

### Not this spec
- Waiting-list engine rules (PAD-669): `notifications.waiting-list-owner-rules`.
- Held PRs #1128 (the coach's add dialog's side) and #1130 ("Ninguém para convidar"): coach screens, not the
  student's.
