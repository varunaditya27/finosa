from datetime import date

from finosa_ml.recurring import Payment

# Made-up payment series with the right answer attached: a frequency, or None when the payments are not a pattern.
# Scores on these flatter the detector, because the same person wrote the rules and the examples (doc 07, section 5).


def series(*pairs: tuple[str, int]) -> list[Payment]:
    return [Payment(date.fromisoformat(d), amount) for d, amount in pairs]


LABELED = [
    ("monthly streaming, 3 months", series(("2026-09-14", 64900), ("2026-10-14", 64900), ("2026-11-14", 64900)), "monthly"),
    ("monthly rent, 6 months", series(*[(f"2026-{m:02d}-01", 2500000) for m in range(7, 13)]), "monthly"),
    ("monthly with weekend shifts", series(("2026-09-14", 64900), ("2026-10-16", 64900), ("2026-11-14", 64900), ("2026-12-14", 64900)), "monthly"),
    ("monthly bill, amount drifts within 10%", series(("2026-09-05", 118000), ("2026-10-05", 124000), ("2026-11-05", 112000)), "monthly"),
    ("weekly milk", series(("2026-11-02", 7000), ("2026-11-09", 7000), ("2026-11-16", 7000), ("2026-11-23", 7000)), "weekly"),
    ("weekly with a day of slack", series(("2026-11-02", 7000), ("2026-11-10", 7000), ("2026-11-16", 7000)), "weekly"),
    ("unsorted input", series(("2026-11-14", 64900), ("2026-09-14", 64900), ("2026-10-14", 64900)), "monthly"),
    # Not patterns: no candidate is the right answer.
    ("two payments only", series(("2026-10-14", 64900), ("2026-11-14", 64900)), None),
    ("one payment", series(("2026-11-14", 64900)), None),
    ("coffee at random times", series(("2026-11-01", 18000), ("2026-11-04", 18000), ("2026-11-19", 18000), ("2026-11-21", 18000)), None),
    ("steady dates, amount jumps", series(("2026-09-14", 64900), ("2026-10-14", 129900), ("2026-11-14", 64900)), None),
    ("a month skipped", series(("2026-08-14", 64900), ("2026-09-14", 64900), ("2026-11-14", 64900)), None),
    ("two payments on one day", series(("2026-10-14", 64900), ("2026-10-14", 64900), ("2026-11-14", 64900)), None),
    ("every 45 days", series(("2026-08-01", 50000), ("2026-09-15", 50000), ("2026-10-30", 50000)), None),
]
