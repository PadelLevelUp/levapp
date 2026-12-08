"""import.onboarding-runner rules 38 to 40 (PAD-952): the history run's proof reads every row back, two people
with one name are refused, and the dry run's classes owed is the number the proof expects.

Drives the real CLI on the history criteria's fixture (see test_history_import_dry_run). All names are invented.
"""
import datetime

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_history_import_apply import (
    _coach_made_state, _history_row, _presence, _run,
)
from padel_app.tests.test_history_import_dry_run import _dry, _history, _roster_run, _written
from padel_app.tests.test_pad827_onboarding_runner import _own_player


def _line(output, name):
    table = output.split("Expected vs app")[1] if "Expected vs app" in output else output
    return next(l for l in table.splitlines() if l.startswith(f"  {name}:") or l.startswith(f"{name}"))


# ---------------------------------------------------------------------------
# rule 40 — the dry run's classes owed
# ---------------------------------------------------------------------------

@pytest.mark.criterion("IMPORT-ONBOARDING-RUNNER-56")
def test_the_dry_run_owed_is_the_number_the_app_will_show(app, tmp_path):
    ids = _roster_run(app, tmp_path)
    data = _history(ids)
    data["expects"].update(_coach_made_state(app, ids))     # Ana owes 2 before the run, Eva has taken 2 walk-ins

    dry = _dry(app, tmp_path, data)

    assert dry.exit_code == 0, dry.output
    ana = next(l for l in dry.output.splitlines() if "Ana Exemplo" in l and "owed" in l)
    eva = next(l for l in dry.output.splitlines() if "Eva Teste" in l and "owed" in l)
    # file alone would say 1 and 7; with the balance before the run: 2 + 2 - 1 and max(-2 + 7, 0)
    assert "owed 3" in ana and "owed 5" in eva, dry.output

    result = _run(app, tmp_path, ids, data)

    assert result.exit_code == 0, result.output
    table = result.output.split("Expected vs app")[1]
    assert "owed 3/3 ✓" in _line(result.output, "Ana Exemplo") and "owed 5/5 ✓" in _line(result.output, "Eva Teste")
    assert "Δ" not in table


# ---------------------------------------------------------------------------
# rule 39 — two people with one name
# ---------------------------------------------------------------------------

@pytest.mark.criterion("IMPORT-ONBOARDING-RUNNER-54")
def test_a_row_for_a_name_two_people_share_is_refused(app, tmp_path):
    ids = _roster_run(app, tmp_path)
    _own_player(app, ids["coach_id"], name="Ana Exemplo")
    data = _history(ids)
    data["expects"]["players"] = 6
    before = _written(app)

    dry = _dry(app, tmp_path, data)
    real = _run(app, tmp_path, ids, data)

    for result in (dry, real):
        assert result.exit_code == 1, result.output
        assert "absences[0] (Ana Exemplo, 2026-09-07" in result.output, result.output
        assert "2 people have this name" in result.output, result.output
    assert _history_row(app) is None and _written(app) == before


@pytest.mark.criterion("IMPORT-ONBOARDING-RUNNER-55")
def test_a_shared_name_no_row_names_refuses_nothing(app, tmp_path):
    ids = _roster_run(app, tmp_path)
    _own_player(app, ids["coach_id"], name="Rui Ficticio")      # a second Rui; the file has no row for him
    data = _history(ids)
    data["expects"]["players"] = 6

    dry = _dry(app, tmp_path, data)

    assert dry.exit_code == 0, dry.output


# ---------------------------------------------------------------------------
# rule 38 — every row read back
# ---------------------------------------------------------------------------

@pytest.mark.criterion("IMPORT-ONBOARDING-RUNNER-52")
def test_a_row_on_the_wrong_day_fails_the_run_though_the_totals_agree(app, tmp_path, monkeypatch):
    from padel_app.models import LessonInstance
    from padel_app.services import onboarding_history

    ids = _roster_run(app, tmp_path)
    data = _history(ids)
    before, real = _written(app), onboarding_history._prove

    def move_then_prove(*args, **kwargs):
        # Lia's guest row of 28 Sep (Monday 18:00, 60 min) lands on the Monday of 5 Oct instead: both days are
        # inside the period and the minutes add up, so every total the app shows is the same.
        row = _presence("Segunda 18:00", datetime.date(2026, 9, 28), "Lia Inventada")
        other = LessonInstance.query.filter_by(
            lesson_id=row.lesson_instance.lesson_id, original_lesson_occurence_date=datetime.date(2026, 10, 5)).one()
        row.lesson_instance_id = other.id
        db.session.commit()
        return real(*args, **kwargs)

    monkeypatch.setattr(onboarding_history, "_prove", move_then_prove)
    result = _run(app, tmp_path, ids, data)

    assert result.exit_code == 1, result.output
    assert "Lia Inventada" in result.output and "2026-09-28" in result.output and "2026-10-05" in result.output
    assert _history_row(app) is None and _written(app) == before


@pytest.mark.criterion("IMPORT-ONBOARDING-RUNNER-53")
def test_a_correct_run_compares_every_row(app, tmp_path):
    ids = _roster_run(app, tmp_path)

    result = _run(app, tmp_path, ids, _history(ids))

    assert result.exit_code == 0, result.output
    for name, rows in (("Ana Exemplo", 3), ("Lia Inventada", 3), ("Teo Imaginario", 1), ("Eva Teste", 7)):
        assert f"rows {rows}/{rows} ✓" in _line(result.output, name), (name, result.output)
