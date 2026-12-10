from datetime import date
from typing import Annotated

from fastapi import FastAPI
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

from finosa_ml.recurring import Frequency, Payment, detect

# Whole paise written as digits, the same rule as the API (no sign, no decimals, at most 14 digits). Text, not a JSON
# number, because JSON numbers are floating point.
AmountMinor = Annotated[str, Field(pattern=r"^[1-9][0-9]{0,13}$")]

MAX_PAYMENTS = 1000


class Body(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class PaymentIn(Body):
    date: date
    amount_minor: AmountMinor


class DetectRequest(Body):
    payments: Annotated[list[PaymentIn], Field(min_length=1, max_length=MAX_PAYMENTS)]


class CandidateOut(Body):
    frequency: Frequency
    typical_amount_minor: str
    last_date: date
    next_expected_date: date
    occurrences: int
    confidence: float
    reason: str
    model: str
    model_version: str


class DetectResponse(Body):
    candidate: CandidateOut | None


app = FastAPI(title="FinOSA ML service")


@app.post("/recurring/detect")
def detect_recurring(request: DetectRequest) -> DetectResponse:
    candidate = detect([Payment(p.date, int(p.amount_minor)) for p in request.payments])
    if candidate is None:
        return DetectResponse(candidate=None)
    return DetectResponse(
        candidate=CandidateOut(
            frequency=candidate.frequency,
            typical_amount_minor=str(candidate.typical_amount_minor),
            last_date=candidate.last_date,
            next_expected_date=candidate.next_expected_date,
            occurrences=candidate.occurrences,
            confidence=candidate.confidence,
            reason=candidate.reason,
            model=candidate.model,
            model_version=candidate.model_version,
        )
    )
