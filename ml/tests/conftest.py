import pytest

SECRET = "test-secret-that-is-at-least-32-characters-long"


@pytest.fixture(autouse=True)
def shared_secret(monkeypatch):
    monkeypatch.setenv("ML_SHARED_SECRET", SECRET)
