import click
from werkzeug.security import generate_password_hash
from padel_app.sql_db import db


def register_cli(app):
    @app.cli.command("seed")
    @click.option(
        "--table",
        "tables",
        multiple=True,
        help="Seed one table (or repeat --table). Example: --table users --table coaches",
    )
    @click.option(
        "--all-mock-data",
        "--all_mock_data",
        "all_mock_data",
        is_flag=True,
        help="Seed all mock data tables.",
    )
    @click.option("--admin-user", default="admin")
    @click.option("--admin-email", default="admin@example.com")
    @click.option(
        "--admin-password",
        envvar="ADMIN_PASSWORD",
        hide_input=True,
        default=None,
        help="Admin password (used only when seeding admin user).",
    )
    def seed(tables, all_mock_data, admin_user, admin_email, admin_password):
        from padel_app.models import User
        from padel_app.seed import (
            ALL_SEED_TABLES,
            available_table_names,
            normalize_table_name,
            seed_mock_tables,
        )

        with app.app_context():
            if tables and all_mock_data:
                click.echo("❌ Use either --table or --all_mock_data, not both.")
                return

            if tables or all_mock_data:
                requested_tables = []
                if all_mock_data:
                    requested_tables = list(ALL_SEED_TABLES)
                else:
                    invalid_tables = []
                    for table in tables:
                        normalized = normalize_table_name(table)
                        if normalized is None:
                            invalid_tables.append(table)
                        else:
                            requested_tables.append(normalized)

                    if invalid_tables:
                        click.echo(
                            "❌ Unknown table(s): "
                            + ", ".join(sorted(set(invalid_tables)))
                        )
                        click.echo(
                            "Available tables: "
                            + ", ".join(available_table_names())
                        )
                        return

                    requested_tables = list(dict.fromkeys(requested_tables))

                try:
                    results = seed_mock_tables(requested_tables)
                    click.echo("✅ Mock data seeded:")
                    for table_name, result in results.items():
                        click.echo(
                            f" - {table_name}: inserted={result.inserted}, updated={result.updated}"
                        )
                except Exception as exc:
                    db.session.rollback()
                    click.echo(f"❌ Mock seed failed: {exc}")
                    raise
                return

            if not admin_password:
                admin_password = click.prompt(
                    "Admin password",
                    hide_input=True,
                    confirmation_prompt=True,
                )

            admin = User.query.filter_by(username=admin_user).first()
            if not admin:
                admin = User(
                    name=admin_user,
                    username=admin_user,
                    email=admin_email,
                    password=generate_password_hash(admin_password),
                    is_admin=True,
                )
                admin.create()

            click.echo("Seeding done.")

    @app.cli.command("db-reset")
    @click.option(
        "--yes",
        is_flag=True,
        help="Confirm database reset (required).",
    )
    @click.option(
        "--table",
        "tables",
        multiple=True,
        help="Table name(s) to truncate. If omitted, all tables are truncated.",
    )
    def db_reset(yes, tables):
        """Truncate tables and reset identities (DEV ONLY)."""

        if not yes:
            click.echo("❌ Aborted. Use --yes to confirm.")
            return

        click.echo("⚠️  Resetting database…")

        all_tables = set(db.metadata.tables.keys())

        if tables:
            requested_tables = set(tables)
            invalid_tables = requested_tables - all_tables

            if invalid_tables:
                click.echo(
                    f"❌ Unknown table(s): {', '.join(invalid_tables)}"
                )
                return

            table_names = sorted(requested_tables)
        else:
            table_names = sorted(all_tables)

        if not table_names:
            click.echo("ℹ️  No tables found.")
            return

        sql = (
            "TRUNCATE TABLE "
            + ", ".join(table_names)
            + " RESTART IDENTITY CASCADE"
        )

        db.session.execute(sql)
        db.session.commit()

        click.echo(f"✅ Reset {len(table_names)} table(s): {', '.join(table_names)}")

    _register_onboarding(app)
    _register_engine(app)
    _register_blockers(app)


def _register_onboarding(app):
    """import.onboarding-runner (PAD-827): the team's command that loads a new coach's roster.

    Run by the operator on the server; nothing runs it automatically. The work is in
    `services/onboarding_service.py` (R-005); this is the command line around it.
    """
    from flask.cli import AppGroup

    onboarding = AppGroup("onboarding", help="Load a new coach's roster from an onboarding file.")

    def _refuse(problems, heading="Refused:"):
        click.echo(heading)
        for problem in problems:
            click.echo(f"  - {problem}")
        raise click.exceptions.Exit(1)

    def _require_database(service, database):
        """Rule 6: a run that writes names the database it is connected to."""
        connected = service.connected_database()
        if database != connected:
            given = f'"{database}" was given' if database else "none was given"
            _refuse([f'--database must name the connected database "{connected}"; {given}'])
        return connected

    @onboarding.command("apply")
    @click.argument("file")
    @click.option("--dry-run", is_flag=True, help="Check the file and the target, print the plan, write nothing.")
    @click.option("--database", default=None, help="Name of the connected database (required unless --dry-run).")
    def onboarding_apply(file, dry_run, database):
        """Apply the onboarding FILE (a path, or - for standard input)."""
        from padel_app.services import onboarding_service as service

        try:
            if file == "-":
                raw = click.get_binary_stream("stdin").read()
            else:
                with open(file, "rb") as handle:
                    raw = handle.read()
        except OSError as exc:
            _refuse([f"cannot read {file}: {exc}"])

        try:
            data = service.parse(raw)
        except service.OnboardingRefused as exc:
            _refuse(exc.problems)
        problems = service.validate_file(data)
        if problems:
            _refuse(problems)
        if not dry_run:
            _require_database(service, database)

        coach, club, problems = service.check_target(data)
        if problems:
            _refuse(problems)
        if "history" in data:
            from padel_app.services import onboarding_history as history

            problems = history.target_problems(data, coach)
            history_plan = history.plan(data, coach)
            for line in history.plan_lines(data, coach, club, history_plan):
                click.echo(line)
            if problems + history_plan.problems:
                _refuse(problems + history_plan.problems)
            if dry_run:
                click.echo("Dry run: nothing written.")
                return
            try:
                run, lines = history.apply(data, raw, coach, club, history_plan)
            except service.OnboardingFailed as exc:
                _refuse([str(exc)], heading="Failed:")
            for line in lines:
                click.echo(line)
            click.echo(f"Applied onboarding {data['id']} as import #{run.id}.")
            click.echo(f"Undo with: flask onboarding revert {data['id']} --database {service.connected_database()}")
            return
        for line in service.plan_lines(data, coach, club):
            click.echo(line)
        if dry_run:
            click.echo("Dry run: nothing written.")
            return

        try:
            run = service.apply(data, raw, coach, club)
        except service.OnboardingFailed as exc:
            _refuse([str(exc)], heading="Failed:")
        click.echo(f"Applied onboarding {data['id']} as import #{run.id}.")
        click.echo(f"Undo with: flask onboarding revert {data['id']} --database {service.connected_database()}")

    @onboarding.command("revert")
    @click.argument("onboarding_id")
    @click.option("--database", default=None, help="Name of the connected database (required).")
    def onboarding_revert(onboarding_id, database):
        """Delete everything the onboarding ONBOARDING_ID created."""
        from padel_app.services import onboarding_service as service

        _require_database(service, database)
        try:
            notes = []
            deleted = service.revert(onboarding_id, notes)
        except service.OnboardingRefused as exc:
            _refuse(exc.problems)
        for note in notes:
            click.echo(note)
        removed = ", ".join(f"{count} {kind}" for kind, count in deleted.items()) or "nothing"
        click.echo(f"Reverted onboarding {onboarding_id}: removed {removed}.")

    @onboarding.command("notifications")
    @click.argument("onboarding_id")
    @click.argument("state", type=click.Choice(["on", "off"]))
    @click.option("--dry-run", is_flag=True, help="List what would be written and sent at once; write nothing.")
    @click.option("--database", default=None, help="Name of the connected database (required unless --dry-run).")
    def onboarding_notifications(onboarding_id, state, dry_run, database):
        """Switch the notifications of the classes of the roster run ONBOARDING_ID on or off (PAD-950)."""
        from padel_app.services import onboarding_service as service

        if not dry_run:
            _require_database(service, database)
        try:
            lines = service.switch_notifications(onboarding_id, state == "on", dry_run=dry_run)
        except service.OnboardingRefused as exc:
            _refuse(exc.problems)
        for line in lines:
            click.echo(line)

    @onboarding.command("list")
    def onboarding_list():
        """Every onboarding run, oldest first."""
        from padel_app.services import onboarding_service as service

        listed = service.runs()
        if not listed:
            click.echo("No onboarding has been applied.")
            return
        for run in listed:
            click.echo(
                f"{run['id']}  coach #{run['coach_id']} {run['coach_name']}  "
                f"{run['applied_at']:%Y-%m-%d %H:%M}  {run['status']}  {run['counts']}  (import #{run['import_id']})"
            )

    app.cli.add_command(onboarding)


def _register_engine(app):
    """The per-coach engine switch (notifications.config rule 18; PAD-918). Run by the operator on the
    server; nothing runs it automatically. ``switch`` is one way by the rule; ``pause`` and ``resume``
    turn the coach's automatic invitations off and on (``autoNotifyEnabled``), the recovery the rules
    allow: a paused coach's sessions are listed by neither engine's automatic run."""
    from flask.cli import AppGroup

    engine = AppGroup("engine", help="The new invitation engine: switch a coach, see where they stand.")

    def _config(coach_id):
        from padel_app.models.coaches import Coach
        from padel_app.models.notification_config import NotificationConfig
        from padel_app.sql_db import db

        if db.session.get(Coach, coach_id) is None:
            click.echo(f"Refused: no coach #{coach_id}.")
            raise click.exceptions.Exit(1)
        return NotificationConfig.query.filter_by(coach_id=coach_id).first()

    def _status(coach_id):
        from padel_app.models import EngineSession
        from padel_app.services.engine_store import TableStore

        config = _config(coach_id)
        version = (config.engine_version if config else "old") or "old"
        switched = config.engine_switched_at.isoformat() if config and config.engine_switched_at else "-"
        auto = bool(config and config.auto_notify_enabled)
        rows = {str(r.lesson_instance_id) for r in EngineSession.query.filter_by(coach_id=coach_id).all()}
        store = TableStore()
        listed = [s for s in store.sessions() if s in rows]
        filling = [s for s in listed if s in store.last_fills]
        click.echo(f"coach #{coach_id}: engine {version}, switched at {switched}, automatic invitations "
                   f"{'on' if auto else 'off'}; {len(rows)} new-engine sessions, {len(listed)} listed now, "
                   f"{len(filling)} filling")

    @engine.command("drain-state")
    @click.argument("coach_id", type=int)
    def engine_drain_state(coach_id):
        """How far COACH_ID has drained (rule 18, PAD-921): the old-engine sessions left, the last one's
        start, the open old vacancies. Computed now, never stored."""
        from padel_app.services.engine_switch import drain_state

        _config(coach_id)
        state = drain_state(coach_id)
        last = state["lastStart"].isoformat() if state["lastStart"] else "-"
        click.echo(f"coach #{coach_id}: engine {state['engine']}; {len(state['oldSessions'])} old-engine sessions "
                   f"left, the last at {last}; {state['openVacancies']} open old vacancies; "
                   f"{'drained' if state['drained'] else 'not drained'}")

    @engine.command("status")
    @click.argument("coach_id", type=int)
    def engine_status(coach_id):
        """Where COACH_ID stands: engine, switch time, automatic invitations, new-engine sessions."""
        _status(coach_id)

    @engine.command("switch")
    @click.argument("coach_id", type=int)
    @click.option("--yes", is_flag=True, help="Confirm: the switch is one way (notifications.config rule 18).")
    def engine_switch(coach_id, yes):
        """Switch COACH_ID to the new engine; every not-started session of theirs goes to it (PAD-944 wave 6)."""
        from padel_app.services.engine_switch import switch_coach

        _config(coach_id)
        if not yes:
            click.echo("Refused: the switch is one way; pass --yes to confirm.")
            raise click.exceptions.Exit(1)
        adopted = switch_coach(coach_id)
        click.echo(f"switched; {len(adopted)} sessions adopted: {', '.join(adopted) or '-'}")
        _status(coach_id)

    def _set_auto(coach_id, on):
        from padel_app.services.notification_service import update_config

        _config(coach_id)
        update_config(coach_id, {"autoNotifyEnabled": on})
        _status(coach_id)

    @engine.command("pause")
    @click.argument("coach_id", type=int)
    def engine_pause(coach_id):
        """Turn COACH_ID's automatic invitations off: nothing more is sent on its own, on either engine."""
        _set_auto(coach_id, False)

    @engine.command("resume")
    @click.argument("coach_id", type=int)
    def engine_resume(coach_id):
        """Turn COACH_ID's automatic invitations back on."""
        _set_auto(coach_id, True)

    app.cli.add_command(engine)


def _register_blockers(app):
    """calendar.student-blockers rule 24 (the owner, 10 Dec 2026): the repair of block marks a deleted block
    left behind. A dry run by default (writes and sends nothing); ``--apply`` asks each coach, Yes or No, about
    the orphaned marks (rule 28) and gives nothing back itself. Run by the operator, on the owner's go for prod; nothing runs it automatically."""
    from flask.cli import AppGroup

    blockers = AppGroup("blockers", help="Students' availability blocks: repair the marks a deleted block left.")

    @blockers.command("repair-marks")
    @click.option("--apply", "apply_", is_flag=True, default=False, help="Ask the coaches (default: dry run).")
    def repair_marks(apply_):
        """List every orphaned block mark (presence id, class id, start, action); with --apply, ask each coach about them (rule 28)."""
        from padel_app.services.blocker_undo_service import repair_orphan_block_marks

        rows = repair_orphan_block_marks(dry_run=not apply_)
        click.echo("presence_id\tclass_id\tstart\taction")
        for r in rows:
            click.echo(f"{r['presenceId']}\t{r['lessonInstanceId']}\t{r['start']}\t{r['action']}")
        asked = sum(1 for r in rows if r["action"] == "asked")
        click.echo(f"{'applied' if apply_ else 'dry run'}: {len(rows)} orphaned marks, {asked} "
                   f"{'asked about' if apply_ else 'would be asked about'}")

    app.cli.add_command(blockers)

    waiting_list = AppGroup("waiting-list", help="Waiting lists: entries whose side is still relative.")

    @waiting_list.command("relative-sides")
    @click.option("--apply", "apply_", is_flag=True, default=False,
                  help="Convert the exact entries (default: dry run, writes nothing).")
    def relative_sides(apply_):
        """notifications.engine-settings rule 4: list every students'-list entry stored as own/other (the
        choice relative to the student's side with the coach), what it means with the link now and whether
        its conversion is exact; with --apply, convert the exact ones only. The rest are the owner's call."""
        from padel_app.services.relative_sides import convert
        from padel_app.sql_db import db
        from padel_app.utils.dates import utc_to_wall_naive, utcnow_naive

        rows = convert(db.session.connection(), utc_to_wall_naive(utcnow_naive()), apply=apply_)
        if apply_:
            db.session.commit()
        click.echo("entry_id\tclass_id\tplayer_id\tstart\tstored\tlink_side\tmeans_now\texact")
        for r in rows:
            click.echo(f"{r['entryId']}\t{r['lessonInstanceId']}\t{r['playerId']}\t{r['start']}\t{r['stored']}\t"
                       f"{r['linkSide']}\t{r['meansNow']}\t{'yes' if r['exact'] else 'no'}")
        exact = sum(1 for r in rows if r["exact"])
        click.echo(f"{'applied' if apply_ else 'dry run'}: {len(rows)} relative entries, {exact} exact "
                   f"{'converted' if apply_ else 'would be converted'}, {len(rows) - exact} left for the owner")

    app.cli.add_command(waiting_list)
