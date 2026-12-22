"""PAD-944 wave 2b (notifications.config rule 18, CONFIG-93): the old engine's per-class job families that
nothing arms any more are removed from the job store at boot, by id prefix, before the scheduler resumes.

Their runners are gone (the lesson-date reminder and invitation start, their follow-ups, the late ask), so a
stored row naming one could not be restored: APScheduler would log an ERROR and drop it on its first read.
PAD-944 review: the one-shot families whose runners waves 3a/3b deleted (``decline_next_``, ``approval_now_``,
``invite_now_``, ``pastdue_``) go the same way (CONFIG-93), and a class's own ``reminder_<id>`` /
``invite_start_<id>``, which only the E2E debug route still arms, go too unless ``E2E_DEBUG_ENDPOINTS`` is on
(CONFIG-100). The live jobs stay.
"""
import logging
import pickle
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest

from padel_app import scheduler as sched_mod
from padel_app.tests.test_pad695_worker_role import boot  # noqa: F401 — the real init_scheduler on SQLite

RETIRED = ("reminder_lesson_5_2026-12-20", "reminder_lesson_5_2026-12-20_retry_1797000000",
           "invite_start_lesson_5_2026-12-20", "ask_7_9_1797000000",
           "decline_next_12_34", "approval_now_7", "invite_now_7", "pastdue_7")
DEBUG_ONLY = ("reminder_7", "invite_start_7", "reminder_7_retry_1797000000")
KEPT = ("engine_tick", "read_push_receipts", "retention_sweep")


def _placeholder():
    pass


def _seed(url):
    """Every id in the store, due in an hour. The retired ones name a function this version no longer has;
    the kept ones name one that exists."""
    from apscheduler.job import Job
    from apscheduler.jobstores.sqlalchemy import SQLAlchemyJobStore
    from apscheduler.schedulers.background import BackgroundScheduler
    from apscheduler.triggers.date import DateTrigger

    owner = BackgroundScheduler(timezone="UTC")
    store = SQLAlchemyJobStore(url=url)
    store.start(owner, "default")
    later = datetime.now(timezone.utc) + timedelta(hours=1)
    for job_id in RETIRED + DEBUG_ONLY + KEPT:
        store.add_job(Job(owner, id=job_id, func=_placeholder, trigger=DateTrigger(run_date=later),
                          executor="default", args=(), kwargs={}, name=job_id, misfire_grace_time=60,
                          coalesce=True, max_instances=1, next_run_time=later))
    store.shutdown()
    path = url.removeprefix("sqlite:///")
    with sqlite3.connect(path) as conn:
        for job_id in RETIRED:
            (state,) = conn.execute("SELECT job_state FROM apscheduler_jobs WHERE id = ?", (job_id,)).fetchone()
            restored = pickle.loads(state)
            restored["func"] = "padel_app.scheduler:_run_reminder_for_lesson_occurrence"    # gone in this version
            conn.execute("UPDATE apscheduler_jobs SET job_state = ? WHERE id = ?",
                         (pickle.dumps(restored, pickle.HIGHEST_PROTOCOL), job_id))
    return path


def _stored_ids(path):
    with sqlite3.connect(path) as conn:
        return {row[0] for row in conn.execute("SELECT id FROM apscheduler_jobs")}


@pytest.mark.criterion("NOTIFICATIONS-CONFIG-93")
def test_a_boot_that_runs_the_jobs_removes_the_retired_class_jobs(boot, monkeypatch, caplog):  # noqa: F811
    monkeypatch.setattr(sched_mod, "_start_push_drainer", lambda app: None)
    monkeypatch.setattr(sched_mod, "_start_scheduler_leadership", lambda app, s: sched_mod._become_runner(app, s))
    db_path = _seed(boot.url)

    with caplog.at_level(logging.ERROR, logger="apscheduler"):
        _app, sched, _ = boot(ROLE="api", WORKER_SPLIT="off")
        stored = {job.id for job in sched.get_jobs()}                       # reads every stored job

    assert not _stored_ids(db_path) & set(RETIRED + DEBUG_ONLY)
    assert set(KEPT) <= stored
    assert [r.getMessage() for r in caplog.records if r.levelno >= logging.ERROR] == []


@pytest.mark.criterion("NOTIFICATIONS-CONFIG-100")
def test_with_the_e2e_switch_on_a_class_s_own_jobs_stay(boot, monkeypatch, caplog):  # noqa: F811
    """The E2E specs that still arm a class's reminder through the debug route keep it across a boot."""
    monkeypatch.setenv("E2E_DEBUG_ENDPOINTS", "1")
    monkeypatch.setattr(sched_mod, "_start_push_drainer", lambda app: None)
    monkeypatch.setattr(sched_mod, "_start_scheduler_leadership", lambda app, s: sched_mod._become_runner(app, s))
    db_path = _seed(boot.url)

    with caplog.at_level(logging.ERROR, logger="apscheduler"):
        _app, sched, _ = boot(ROLE="api", WORKER_SPLIT="off")
        stored = {job.id for job in sched.get_jobs()}

    assert not _stored_ids(db_path) & set(RETIRED)
    assert set(DEBUG_ONLY + KEPT) <= stored


@pytest.mark.criterion("NOTIFICATIONS-CONFIG-93")
def test_a_job_store_client_leaves_the_class_jobs_to_the_runner(boot):  # noqa: F811
    db_path = _seed(boot.url)
    boot(ROLE="api", WORKER_SPLIT="on")
    assert _stored_ids(db_path) >= set(RETIRED)


@pytest.mark.criterion("NOTIFICATIONS-CONFIG-93")
def test_the_in_memory_store_is_swept_by_id(app):
    """TEST_MODE's store has no table: the same families go, by id."""
    from apscheduler.jobstores.memory import MemoryJobStore
    from apscheduler.schedulers.background import BackgroundScheduler

    sched = BackgroundScheduler(jobstores={"default": MemoryJobStore()}, timezone="UTC")
    sched.start(paused=True)
    try:
        later = datetime.now(timezone.utc) + timedelta(hours=1)
        for job_id in RETIRED + DEBUG_ONLY + KEPT:
            sched.add_job(_placeholder, "date", run_date=later, id=job_id)
        sched_mod._remove_retired_job_families(sched, logging.getLogger("test"))
        assert {job.id for job in sched.get_jobs()} == set(KEPT)
    finally:
        sched.shutdown(wait=False)
