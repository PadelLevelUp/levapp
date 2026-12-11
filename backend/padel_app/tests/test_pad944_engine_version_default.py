"""notifications.config rule 18 (NOTIFICATIONS-CONFIG-90; PAD-944): a configuration row written without an engine
is on the new engine, in the database (a raw insert naming only the coach) and in the model (a row built in code
without one, switched as it is written: `new` is never written without `engine_switched_at`)."""
import pytest

from padel_app.sql_db import db


@pytest.mark.criterion("NOTIFICATIONS-CONFIG-90")
def test_a_row_written_without_an_engine_is_on_the_new_engine(app):
    from padel_app.models.coaches import Coach
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.models.users import User

    with app.app_context():
        coaches = []
        for name in ("pad944-raw", "pad944-orm"):
            user = User(name=name, username=name, email=f"{name}@test.com", password="x", status="active")
            db.session.add(user)
            db.session.flush()
            coach = Coach(user_id=user.id)
            db.session.add(coach)
            db.session.flush()
            coaches.append(coach.id)
        db.session.commit()

        db.session.execute(db.text("INSERT INTO notification_configs (coach_id, auto_notify_enabled) VALUES (:c, :off)"), {"c": coaches[0], "off": False})
        db.session.add(NotificationConfig(coach_id=coaches[1]))
        db.session.commit()
        db.session.expire_all()

        raw = NotificationConfig.query.filter_by(coach_id=coaches[0]).one()
        orm = NotificationConfig.query.filter_by(coach_id=coaches[1]).one()
        assert raw.engine_version == "new"
        assert orm.engine_version == "new" and orm.engine_switched_at is not None
