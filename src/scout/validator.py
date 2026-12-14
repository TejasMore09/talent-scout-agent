"""The number validator: every number in the brief's prose must come from the computed stats.

Pure functions, no LLM. `unsupported_numbers(text, allowed)` returns the numbers in `text`
that match no allowed value. A written number matches when it is within half a unit of its
last shown digit, in the unit it is written in:

    "35%"        -> 0.35 +- 0.005        (shares are stored as 0..1)
    "14.5 lakh"  -> 1,450,000 +- 5,000
    "128k"       -> 128,000 +- 500
    "1.45M"      -> 1,450,000 +- 5,000
    "1,450,000"  -> 1,450,000 +- 0.5

Ignored on purpose: numbers glued to letters ("P25", "25th"), denominators ("4/7"), the fixed
window words ("last 7 days", "top 5") and calendar years.
"""

import re
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel

UNIT_SCALE: dict[str, float] = {
    "%": 0.01, "percent": 0.01, "k": 1e3, "m": 1e6, "million": 1e6,
    "lakh": 1e5, "lakhs": 1e5, "lpa": 1e5, "crore": 1e7, "crores": 1e7, "x": 1.0,
}
_NUMBER = re.compile(
    r"(?<![\w./])(\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?)"
    r"(?:\s?(%|percent\b|k\b|m\b|million\b|lakhs?\b|lpa\b|crores?\b)|(x)\b)?"
    r"(?![\w%])",
    re.IGNORECASE,
)
_RANGE_GAP = re.compile(r"^\s*(?:[-–—]|to)\s*$")
_WINDOW_AFTER = re.compile(r"^\s*-?\s*days?\b", re.IGNORECASE)
_TOP_BEFORE = re.compile(r"\btop\s*$", re.IGNORECASE)
WINDOW_DAYS = {7, 14, 30, 60, 90}


@dataclass(frozen=True)
class TextNumber:
    text: str          # as written, e.g. "14.5 lakh"
    value: float       # in base units (a fraction for percentages)
    tolerance: float   # half a unit of the last shown digit, in base units


def _decimals(digits: str) -> int:
    return len(digits.split(".")[1]) if "." in digits else 0


def find_numbers(text: str) -> list[TextNumber]:
    """Every number written in `text`, with its unit applied. Ranges share their unit ("11.0–16.0 lakh")."""
    matches = list(_NUMBER.finditer(text))
    found = []
    for i, match in enumerate(matches):
        digits, unit = match.group(1), (match.group(2) or match.group(3) or "").lower()
        next_unit = matches[i + 1].group(2) if i + 1 < len(matches) else None
        if not unit and next_unit and _RANGE_GAP.match(text[match.end():matches[i + 1].start()]):
            unit = next_unit.lower()  # "11.0–16.0 lakh": 11.0 is lakh too
        raw = float(digits.replace(",", ""))
        if _ignored(text, match, raw, digits, unit):
            continue
        scale = UNIT_SCALE.get(unit, 1.0)
        found.append(TextNumber(text=match.group(0).strip(), value=raw * scale,
                                tolerance=0.5 * 10 ** -_decimals(digits) * scale))
    return found


def _ignored(text: str, match: re.Match[str], raw: float, digits: str, unit: str) -> bool:
    before, after = text[:match.start()], text[match.end():]
    if unit:
        return False
    if raw in WINDOW_DAYS and _WINDOW_AFTER.match(after):
        return True                                   # "last 7 days", "30-day"
    if _TOP_BEFORE.search(before):
        return True                                   # "top 5 employers"
    return "," not in digits and "." not in digits and 1990 <= raw <= 2099  # a calendar year


def collect_numbers(value: Any) -> list[float]:
    """Every number in a stats object (walks models, dicts and lists; booleans are not numbers)."""
    if isinstance(value, BaseModel):
        # One posting's salary (pay.by_posting) is not a market figure the brief may quote.
        dumped = value.model_dump(exclude={"evidence", "as_of"})
        if isinstance(dumped.get("pay"), dict):
            dumped["pay"].pop("by_posting", None)
        return collect_numbers(dumped)
    if isinstance(value, bool):
        return []
    if isinstance(value, int | float):
        return [float(value)]
    if isinstance(value, dict):
        return [n for v in value.values() for n in collect_numbers(v)]
    if isinstance(value, list | tuple):
        return [n for v in value for n in collect_numbers(v)]
    return []


def allowed_numbers(stats: BaseModel, fact_texts: Iterable[str]) -> list[float]:
    """The stats' numbers plus the numbers in the code-written facts (same numbers, as formatted)."""
    numbers = collect_numbers(stats)
    for text in fact_texts:
        numbers.extend(n.value for n in find_numbers(text))
    return sorted(set(numbers))


def unsupported_numbers(text: str, allowed: list[float]) -> list[str]:
    """Numbers in `text` that match no allowed value within their tolerance."""
    return [n.text for n in find_numbers(text)
            if not any(abs(a - n.value) <= n.tolerance + 1e-9 for a in allowed)]


_SENTENCE_END = re.compile(r"(?<=[.!?])\s+(?=[A-Z₹$£€\"'(])")


def split_sentences(text: str) -> list[str]:
    return [s.strip() for s in _SENTENCE_END.split(text.strip()) if s.strip()]
