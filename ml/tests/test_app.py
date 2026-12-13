import pytest
from fastapi.testclient import TestClient

from finosa_ml.app import app
from tests.conftest import SECRET

client = TestClient(app, headers={"Authorization": f"Bearer {SECRET}"})

MONTHLY = [
    {"date": "2026-09-14", "amountMinor": "64900"},
    {"date": "2026-10-14", "amountMinor": "64900"},
    {"date": "2026-11-14", "amountMinor": "64900"},
]


def post(body):
    return client.post("/recurring/detect", json=body)


def test_returns_the_candidate_with_amounts_as_text():
    res = post({"payments": MONTHLY})
    assert res.status_code == 200
    assert res.json() == {
        "candidate": {
            "frequency": "monthly",
            "typicalAmountMinor": "64900",
            "lastDate": "2026-11-14",
            "nextExpectedDate": "2026-12-14",
            "occurrences": 3,
            "confidence": 0.6,
            "reason": "3 payments, gaps of 30 and 31 days, amounts within 10% of the middle amount",
            "model": "rules",
            "modelVersion": "1",
        }
    }


def test_answers_null_when_there_is_no_pattern():
    res = post({"payments": MONTHLY[:2]})
    assert res.status_code == 200
    assert res.json() == {"candidate": None}


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"payments": []},
        {"payments": [{"date": "2026-09-14", "amountMinor": 64900}]},
        {"payments": [{"date": "2026-09-14", "amountMinor": "0"}]},
        {"payments": [{"date": "2026-09-14", "amountMinor": "-5"}]},
        {"payments": [{"date": "2026-09-14", "amountMinor": "12.50"}]},
        {"payments": [{"date": "2026-09-14", "amountMinor": "123456789012345"}]},
        {"payments": [{"date": "14/09/2026", "amountMinor": "100"}]},
        {"payments": [{"date": "2026-09-14", "amountMinor": "100", "extra": 1}]},
        {"payments": MONTHLY, "extra": 1},
        {"payments": [MONTHLY[0]] * 1001},
    ],
    ids=["no-payments-key", "empty", "number-amount", "zero", "negative", "decimal", "too-long", "bad-date", "extra-field", "extra-top", "too-many"],
)
def test_rejects_bad_input_with_422(body):
    assert post(body).status_code == 422


WRONG_HEADERS = {
    "missing": {},
    "wrong-secret": {"Authorization": "Bearer not-the-secret"},
    "wrong-scheme": {"Authorization": f"Basic {SECRET}"},
    "no-scheme": {"Authorization": SECRET},
    "empty": {"Authorization": "Bearer "},
}


@pytest.mark.parametrize("headers", WRONG_HEADERS.values(), ids=WRONG_HEADERS.keys())
def test_refuses_a_request_without_the_shared_secret(headers):
    res = TestClient(app).post("/recurring/detect", json={"payments": MONTHLY}, headers=headers)
    assert res.status_code == 401
    assert res.headers["www-authenticate"] == "Bearer"


@pytest.mark.parametrize("scheme", ["Bearer", "bearer", "BEARER"])
def test_accepts_the_scheme_in_any_letter_case(scheme):
    res = TestClient(app).post("/recurring/detect", json={"payments": MONTHLY}, headers={"Authorization": f"{scheme} {SECRET}"})
    assert res.status_code == 200


def test_refuses_before_looking_at_the_body():
    assert TestClient(app).post("/recurring/detect", json={}).status_code == 401


@pytest.mark.parametrize("secret", [None, "", "too-short"], ids=["unset", "empty", "short"])
def test_will_not_start_without_a_long_enough_secret(monkeypatch, secret):
    if secret is None:
        monkeypatch.delenv("ML_SHARED_SECRET")
    else:
        monkeypatch.setenv("ML_SHARED_SECRET", secret)
    with pytest.raises(RuntimeError, match="ML_SHARED_SECRET"):
        with TestClient(app):
            pass


def test_refuses_every_request_if_the_secret_vanishes(monkeypatch):
    monkeypatch.delenv("ML_SHARED_SECRET")
    with pytest.raises(RuntimeError, match="ML_SHARED_SECRET"):
        client.post("/recurring/detect", json={"payments": MONTHLY})
