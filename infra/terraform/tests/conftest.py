"""Registers the `criterion` marker, so these tests run alone without an unknown-marker warning
(the backend lanes register it too, in backend/padel_app/tests/conftest.py)."""


def pytest_configure(config):
    config.addinivalue_line(
        "markers", "criterion(id): the spec criterion this test proves (specflow, cortex specs index)"
    )
