---
id: training.exercises
status: implemented
depends_on: [auth.login, levels.coach-levels]
serves: [P-TRAINING-1]
governed_by: []
---

# training.exercises


### Intent
Coaches create and manage a library of padel exercises with types, difficulty, court diagrams, and level targeting.

### Entities
- **Exercise** (`exercises`): name, description, type (enum), custom_type, difficulty (1-5), level_ids (JSON array of CoachLevel IDs), diagram (JSON CourtDiagram), notes, owner_coach_id
- **Association_CoachExercise** (`coach_exercise`): coach_id, exercise_id, role (owner|follower)

### Rules
1. Types: attack, defense, serve, return, volley, transition, warm_up, footwork, custom. The server
   refuses a type outside this list, for every client.
2. `custom_type` used when type is "custom"
3. Difficulty: 1 (Beginner) to 5 (Expert). The server refuses a difficulty outside 1 to 5, for every client.
4. `level_ids`: JSON array of CoachLevel IDs this exercise targets
5. `diagram`: opaque JSON owned by the board spec. Two shapes exist: legacy v1
   `{elements: [{id, type, x, y, endX, endY, label, curve, rotation}]}` (`training.court-diagram`)
   and v2 `{version: 2, mode, pieces, steps}` (`training.tactical-board`). The backend stores and
   returns whichever it receives; the frontend upgrades v1 to v2 on read and writes v2.
6. v1 element types: player_1, player_2, player_3, player_4, coach, cone, blocker, ball, arrow,
   movement. v2 piece kinds and step shape: see `training.tactical-board`.
7. Owner coach has full CRUD; follower coaches have read access. Sharing an exercise with another
   coach is wanted behaviour but **not built yet**: a follower row is honoured on read and on
   planning, and no route or screen writes one today.
8. CRUD: GET/POST/PUT/DELETE `/api/app/exercises/{id}`
9. Every exercise endpoint is **coach-only** and returns **403** to a caller with no coach profile.
   The role check belongs on the route (`require_coach()`), not only in the service: today the 403
   is produced incidentally by each service's own `if coach is None` guard, so the contract holds
   only for as long as every service remembers to check. A service refactor that dropped its guard
   would silently turn these into 500s, which is the failure mode `settings.role-scope` rule 7
   already prohibits elsewhere.

### Acceptance Criteria

#### TRAINING-EXERCISES-1: Create exercise
- **Given** an authenticated coach
- **When** they POST to `/api/app/exercises` with `{"name": "Cross Court Rally", "type": "attack", "difficulty": 3}`
- **Then** an Exercise record is created with owner_coach_id = coach's id
- **And** a coach_exercise association with role "owner" is created

#### TRAINING-EXERCISES-2: Filter by type
- **Given** 5 exercises: 2 attack, 2 defense, 1 serve
- **When** filtering by type "attack"
- **Then** only the 2 attack exercises are returned

#### TRAINING-EXERCISES-3: Edit exercise
- **Given** an exercise owned by the coach
- **When** they PUT to `/api/app/exercises/{id}` with updated data
- **Then** the exercise is updated

#### TRAINING-EXERCISES-4: Delete exercise
- **Given** an exercise owned by the coach
- **When** they DELETE `/api/app/exercises/{id}`
- **Then** the exercise is removed

#### TRAINING-EXERCISES-5: A coach reads and writes their own exercises and groups (rules 7, 8, 9)
- **Given** a coach who owns one exercise and one group, and a coach who owns none
- **When** each lists exercises and groups, and the first creates, renames and deletes an exercise and creates a group
- **Then** the first coach's lists hold exactly their exercise and their group, with ids as strings, and the second coach's lists are empty
- **And** create answers 201, the rename 200 with the new name, the delete 204, and the group create 201
test: `backend/padel_app/tests/test_backend_500_fixes.py` › `test_exercises_endpoint_still_works_for_coach` (+3 more)

#### TRAINING-EXERCISES-6: Every exercise and group route answers an anonymous caller with 401 (rule 9)
- **Given** no `Authorization` header
- **When** each of the exercise and exercise-group routes is called with its method
- **Then** every answer is 401
test: `backend/padel_app/tests/test_training_players_role_authz.py` › `test_anonymous_callers_are_still_rejected`

#### TRAINING-EXERCISES-7: The exercise form refuses what rules 1 and 3 do not allow (rules 1, 3)
- **Given** the exercise form with a name, the type `volley` and difficulty 3
- **When** the coach submits it, and submits it again with a blank name, with a type outside the list, and with difficulty 0, 6 or 2.5
- **Then** the form's schema accepts the first and refuses each of the others
- **And** difficulty 1 and difficulty 5 are accepted
test: `frontend/packages/validation/src/index.test.ts` › `parses valid input` (+3 more)

#### TRAINING-EXERCISES-8: The server refuses a type or difficulty that rules 1 and 3 do not allow (rules 1, 3)
- **Given** a coach
- **When** they create an exercise through `POST /api/app/exercises` with no type, with the type `smash`, or with difficulty 0, 6 or 2.5, and then with the type `volley` and difficulty 5
- **And** they edit an exercise of theirs through `PUT /api/app/exercises/<id>` with the type `smash`, or with difficulty 0
- **Then** each refused request answers 400 and writes nothing
- **And** the valid exercise is created with 201

#### TRAINING-EXERCISES-9: The iOS exercise library's cards name the type and difficulty in the user's language, as the web does (rules 1, 2, 3)
- **Given** a coach's exercise of type `attack` and difficulty 2, and one of type `custom` with the custom type "Bandeja", on iOS in Portuguese
- **When** the Exercises tab lists them
- **Then** the first card's badges read "Ataque" and "2 · Básico" (`training.exerciseType.*`, `training.difficulty.*`, the keys the web uses), never "Attack" or "Basic"
- **And** the custom exercise's type badge reads "Bandeja"; a type or difficulty with no key shows its raw value
- **And** the tab's type and difficulty filters read the same keys
test: `frontend/apps/mobile/src/features/training/exercises-tab-labels.test.tsx` › `[TRAINING-EXERCISES-9]`

#### TRAINING-EXERCISES-10: The iOS Training tabs count their exercises and groups in the user's language (rule 8)
- **Given** a coach on iOS in Portuguese with one exercise and one group, then with two of each
- **When** the Exercises and Groups tabs render
- **Then** the count line reads "1 exercício" / "2 exercícios" (`training.folder.exerciseCount`) and "1 grupo" / "2 grupos" (`training.groups.count`), never the English "exercises" or "groups"
- **And** both keys have `_one`, `_other` and `_zero` forms in pt and en (the web shows no count line on these pages)
test: `frontend/apps/mobile/src/features/training/training-tabs-count.test.tsx` › `[TRAINING-EXERCISES-10]`
