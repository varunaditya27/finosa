from datetime import date

import pytest

from finosa_ml.recurring import detect

from .examples import LABELED, series


@pytest.mark.parametrize(("name", "payments", "expected"), LABELED, ids=[e[0] for e in LABELED])
def test_labeled_examples(name, payments, expected):
    candidate = detect(payments)
    assert (candidate.frequency if candidate else None) == expected


def test_reports_what_it_found_and_why():
    candidate = detect(series(("2026-09-14", 64900), ("2026-10-14", 64900), ("2026-11-14", 64900)))
    assert candidate is not None
    assert candidate.frequency == "monthly"
    assert candidate.typical_amount_minor == 64900
    assert candidate.last_date == date(2026, 11, 14)
    assert candidate.next_expected_date == date(2026, 12, 14)
    assert candidate.occurrences == 3
    assert candidate.reason == "3 payments, gaps of 30 and 31 days, amounts within 10% of the middle amount"
    assert (candidate.model, candidate.model_version) == ("rules", "1")


def test_more_payments_give_more_confidence_up_to_a_cap():
    def confidence(n: int) -> float:
        months = [(f"2026-{m:02d}-01", 100000) for m in range(1, n + 1)]
        return detect(series(*months)).confidence

    assert confidence(3) < confidence(4) < confidence(5) < confidence(6)
    assert confidence(6) == confidence(12) <= 1


def test_amounts_are_compared_as_whole_paise_with_no_rounding():
    # 10% of 100000 is exactly 10000: 110000 is in, 110001 is out.
    inside = series(("2026-09-01", 100000), ("2026-10-01", 100000), ("2026-11-01", 110000))
    outside = series(("2026-09-01", 100000), ("2026-10-01", 100000), ("2026-11-01", 110001))
    assert detect(inside) is not None
    assert detect(outside) is None


def test_typical_amount_is_the_middle_one_so_a_single_odd_payment_does_not_move_it():
    candidate = detect(series(("2026-08-01", 100000), ("2026-09-01", 100000), ("2026-10-01", 100000), ("2026-11-01", 105000)))
    assert candidate.typical_amount_minor == 100000


def test_quality_on_the_labeled_examples():
    answers = [((c.frequency if (c := detect(p)) else None), expected) for _, p, expected in LABELED]
    found = [(got, want) for got, want in answers if got is not None]
    patterns = [(got, want) for got, want in answers if want is not None]
    precision = sum(got == want for got, want in found) / len(found)
    recall = sum(got == want for got, want in patterns) / len(patterns)
    assert precision == 1
    assert recall == 1
