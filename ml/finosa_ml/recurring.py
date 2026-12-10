from dataclasses import dataclass
from datetime import date, timedelta
from statistics import median_low
from typing import Literal

Frequency = Literal["weekly", "monthly"]

MODEL = "rules"
MODEL_VERSION = "1"

MIN_PAYMENTS = 3
AMOUNT_TOLERANCE_PERCENT = 10

# Every gap between neighbouring payments must fall inside the range, so one missed or doubled payment is not a pattern.
# The slack covers weekends and bank holidays that move a payment by a day or two. These ranges are placeholders, not measured.
# shortcut: only weekly and monthly; fortnightly and yearly need their own ranges and, for yearly, years of history.
GAP_RANGES: list[tuple[Frequency, range]] = [("weekly", range(5, 10)), ("monthly", range(25, 36))]


@dataclass(frozen=True)
class Payment:
    date: date
    amount_minor: int


@dataclass(frozen=True)
class Candidate:
    frequency: Frequency
    typical_amount_minor: int
    last_date: date
    next_expected_date: date
    occurrences: int
    confidence: float
    reason: str
    model: str
    model_version: str


def _list_gaps(gaps: list[int]) -> str:
    distinct = [str(g) for g in sorted(set(gaps))]
    joined = distinct[0] if len(distinct) == 1 else ", ".join(distinct[:-1]) + " and " + distinct[-1]
    return f"{joined} days"


def detect(payments: list[Payment]) -> Candidate | None:
    """Says whether payments to one payee form a steady weekly or monthly pattern. Never invents an amount: money stays whole paise."""
    if len(payments) < MIN_PAYMENTS:
        return None
    ordered = sorted(payments, key=lambda p: p.date)
    gaps = [(b.date - a.date).days for a, b in zip(ordered, ordered[1:])]

    frequency = next((name for name, allowed in GAP_RANGES if all(g in allowed for g in gaps)), None)
    if frequency is None:
        return None

    # median_low returns one of the actual amounts, so no rounding is involved; the comparison avoids division for the same reason.
    typical = median_low(p.amount_minor for p in ordered)
    if any(abs(p.amount_minor - typical) * 100 > typical * AMOUNT_TOLERANCE_PERCENT for p in ordered):
        return None

    last = ordered[-1].date
    count = len(ordered)
    return Candidate(
        frequency=frequency,
        typical_amount_minor=typical,
        last_date=last,
        next_expected_date=last + timedelta(days=median_low(gaps)),
        occurrences=count,
        confidence=min(90, 30 + 10 * count) / 100,
        reason=f"{count} payments, gaps of {_list_gaps(gaps)}, amounts within {AMOUNT_TOLERANCE_PERCENT}% of the middle amount",
        model=MODEL,
        model_version=MODEL_VERSION,
    )
