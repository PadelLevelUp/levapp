---
id: P-CALENDAR-4
title: "Student controls invitation availability"
status: implemented
---
# Student controls invitation availability

## Outcome

A student marks times they are unavailable so the invitation system stops reaching them then, and the coach is warned before enrolling them into a class that clashes.

- The student's Disponibilidade tab has two cards, each with its own button (PAD-356). Indisponibilidade creates blocks in a sheet (single, or recurring on chosen weekdays between two dates, with an optional reason) and lists them. Pedidos de aula books a class and lists open requests with their state and a withdraw button. A block that ends before it starts is refused.
- A block suppresses automatic invitations for any class overlapping its window.
- A block suppresses every class-slot solicitation for a class inside its window, not automatic invitations alone: manual invitations, reminders and waiting-list offers are held back too, and a coach who sends by hand is told which students were skipped (PAD-107).
- A coach can still enrol a blocked student by hand after confirming a warning; the student is not told about that addition.
- The coach sees only that a student is unavailable at a time, never the block's title, description or reason.
- A student who saves a block over classes they are already in is not asked anything: saving marks those classes "Não vai" at once, the student gets no message and no reminder or attendance request for them, removing, shortening or moving the block asks the coach, Yes or No, whether the student comes back to those classes ("Afinal vou" stays the student's own way back; the owner, 20 Dec 2026), and the coach sees the student is unavailable (PAD-772; owner, 26 Nov 2026: "Nothing should be asked about").

It does not promise a coach's own personal blocks.
