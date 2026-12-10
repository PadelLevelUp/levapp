"""PAD-944 wave 2a (notifications.config rule 18): the old engine's two global jobs are retired.

No process registers ``process_batches`` or ``extend_schedule_window``, and a process that becomes the
one running the jobs removes their stored ids (and the daily catch-up's) before it resumes. The stored
rows name functions this version no longer has: APScheduler cannot restore such a job, so it would log
an ERROR and drop it on its first read; removing the ids first reads nothing. The three ways a process
starts running the jobs are covered: the lock holder (PAD-588), a process with leadership off, and a
scheduler released after an E2E hold (PAD-610).
"""
import logging
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest

from padel_app import scheduler as sched_mod
from padel_app.tests.test_pad695_worker_role import boot  # noqa: F401 — the real init_scheduler on SQLite

RETIRED = ("process_batches", "extend_schedule_window", "extend_schedule_window_catchup")
REGISTERED = {"engine_tick", "read_push_receipts", "prune_delivery_incidents", "retention_sweep",
              "finance_gcp_import"}


def _placeholder():
    pass


def _seed_jobs_an_old_version_stored(url):
    """The three ids in the job store, due an hour ago, each naming a function that no longer exists."""
    import pickle

    from apscheduler.job import Job
    from apscheduler.jobstores.sqlalchemy import SQLAlchemyJobStore
    from apscheduler.schedulers.background import BackgroundScheduler
    from apscheduler.triggers.date import DateTrigger

    owner = BackgroundScheduler(timezone="UTC")
    store = SQLAlchemyJobStore(url=url)
    store.start(owner, "default")
    due = datetime.now(timezone.utc) - timedelta(hours=1)
    for job_id in RETIRED:
        store.add_job(Job(owner, id=job_id, func=_placeholder, trigger=DateTrigger(run_date=due), executor="default",
                          args=(), kwargs={}, name=job_id, misfire_grace_time=60, coalesce=True,
                          max_instances=1, next_run_time=due))
    store.shutdown()
    path = url.removeprefix("sqlite:///")
    with sqlite3.connect(path) as conn:
        for job_id, (state,) in [(j, conn.execute("SELECT job_state FROM apscheduler_jobs WHERE id = ?",
                                                    (j,)).fetchone()) for j in RETIRED]:
            restored = pickle.loads(state)
            restored["func"] = f"padel_app.scheduler:_run_{job_id}"                 # gone in this version
            conn.execute("UPDATE apscheduler_jobs SET job_state = ? WHERE id = ?",
                         (pickle.dumps(restored, pickle.HIGHEST_PROTOCOL), job_id))
    return path


def _stored_ids(path):
    with sqlite3.connect(path) as conn:
        return {row[0] for row in conn.execute("SELECT id FROM apscheduler_jobs")}


@pytest.mark.parametrize("path", ["lock holder", "leadership off", "released after an E2E hold"])
@pytest.mark.criterion("NOTIFICATIONS-CONFIG-101")
def test_a_boot_that_runs_the_jobs_removes_the_old_global_jobs(boot, monkeypatch, caplog, path):  # noqa: F811
    monkeypatch.setattr(sched_mod, "_start_push_drainer", lambda app: None)
    # The lock is taken at once: the leadership thread's acquire is what a lock holder runs.
    monkeypatch.setattr(sched_mod, "_start_scheduler_leadership", lambda app, s: sched_mod._become_runner(app, s))
    db_path = _seed_jobs_an_old_version_stored(boot.url)
    env = {"lock holder": {}, "leadership off": {"SCHEDULER_LEADERSHIP": "off"},
           "released after an E2E hold": {"E2E_SCHEDULER_HELD": "1"}}[path]

    with caplog.at_level(logging.ERROR, logger="apscheduler"):
        app, sched, _ = boot(ROLE="api", WORKER_SPLIT="off", **env)
        if path == "released after an E2E hold":
            assert sched_mod.release_scheduler(app)["released"] is True
        registered = {job.id for job in sched.get_jobs()}                   # reads every stored job

    assert not _stored_ids(db_path) & set(RETIRED)
    assert registered == REGISTERED
    assert [r.getMessage() for r in caplog.records if r.levelno >= logging.ERROR] == []


@pytest.mark.criterion("NOTIFICATIONS-CONFIG-101")
def test_a_job_store_client_leaves_the_store_to_the_runner(boot, monkeypatch):  # noqa: F811
    """The API under the split (delivery.worker-role rule 1) never runs the jobs: it removes nothing, so
    it never deletes rows under a live leader of the previous version."""
    db_path = _seed_jobs_an_old_version_stored(boot.url)
    boot(ROLE="api", WORKER_SPLIT="on")
    assert _stored_ids(db_path) >= set(RETIRED)
