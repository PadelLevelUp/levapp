"""classes.join-requests rule 20 (CLASSES-JOIN-REQUESTS-67): the place a direct join takes keeps the side the request
asked, on the presence (`presences.side`), as a coach's accept does. A "both" request reads "Ambos -> esquerda"
(instance-enrollment rule 13a) and a one-sided student asking the other side reads as that side, not "Dir -> Esq".

Setup is CLASSES-JOIN-REQUESTS-66's: a class of 4, the regular left, two placed right, one left place free.
"""
import pytest

from padel_app.sql_db import db
from padel_app.tests.test_join_both_side_one_sided_student import _ask, _class, _going
from padel_app.tests.test_pad920_direct_join_refusals import _link, _users


def _presence(session, student):
    from padel_app.models.presences import Presence

    db.session.expire_all()
    p = Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(student)).one()
    return p.side, p.assigned_side


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-67")
@pytest.mark.parametrize("asked,link,stored", [("both", "right", "both"), ("left", "right", "left"),
                                               ("both", "both", "both")],
                         ids=["right-student-asks-both", "right-student-asks-left", "both-student-asks-both"])
def test_a_direct_join_keeps_the_side_asked_on_the_presence(app, client, monkeypatch, asked, link, stored):
    with app.app_context():
        store, session, pids = _class(app, monkeypatch)
        student = pids[3]
        _link(store.coach_of(session), student).side = link
        db.session.commit()
        (user,) = _users(student)
    status, body = _ask(app, client, user, session, asked)
    assert (status, body.get("status")) == (201, "accepted"), (status, body)
    with app.app_context():
        assert _going(store, session).get(student) == "L"
        assert _presence(session, student)[0] == stored, _presence(session, student)


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-67")
def test_control_an_older_client_names_no_side_and_writes_none(app, client, monkeypatch):
    """No side named (an older client): nothing asked, nothing written; the link's side is the usual side."""
    with app.app_context():
        store, session, pids = _class(app, monkeypatch)
        student = pids[3]
        _link(store.coach_of(session), student).side = "left"
        db.session.commit()
        (user,) = _users(student)
    status, body = _ask(app, client, user, session, None, capable=False)
    assert (status, body.get("status")) == (201, "accepted"), (status, body)
    with app.app_context():
        assert _presence(session, student)[0] is None
