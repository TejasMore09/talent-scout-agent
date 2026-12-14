"""Phase 3: market statistics computed in code, each number traced to posting ids."""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from scout.analysis import (
    annualise,
    build_stats,
    confidence_for,
    outlook_rating,
    period_from_magnitude,
    period_from_text,
)
from scout.config import FX_PER_EUR
from scout.nodes.stats import currency_assumptions
from scout.state import MarketStats, Posting

AS_OF = datetime(2026, 12, 14, 12, 0, tzinfo=UTC)


def posting(pid: str, *, days_old: float | None = 3, company: str | None = "Acme", low: float | None = None,
            high: float | None = None, predicted: bool = False, title: str = "Data Analyst",
            description: str = "") -> Posting:
    return Posting(
        id=pid, title=title, company=company, location="Bangalore",
        created=None if days_old is None else AS_OF - timedelta(days=days_old),
        description=description, salary_min=low, salary_max=high, salary_is_predicted=predicted,
        url=f"https://example.com/{pid}",
    )


def stats_for(postings: list[Posting], country: str = "in", currency: str | None = None, attempt: int = 1,
              fallback: bool = False) -> MarketStats:
    return build_stats(postings, country, currency, AS_OF, attempt, fallback, postings_fetched=len(postings))


# --- Your five cases ---------------------------------------------------------------------


def test_no_salaries() -> None:
    stats = stats_for([posting(f"p{i}", company=f"Co {i}") for i in range(12)])
    pay = stats.pay
    assert (pay.disclosed_count, pay.used_count, pay.no_pay_count) == (0, 0, 12)
    assert pay.median is None and pay.p25 is None and pay.spread is None and pay.distribution == []
    assert pay.note == "no disclosed pay"
    assert stats.confidence.pay == "Low"
    assert "pay.median" not in stats.evidence


def test_mixed_hourly_and_annual_salaries() -> None:
    stats = stats_for([
        posting("hourly", low=45, high=55),             # 50/hr -> x2080 = 104,000
        posting("annual", low=85_000, high=95_000),     # 90,000/yr
        posting("estimate", low=500_000, high=600_000, predicted=True),  # Adzuna estimate: never used
    ], country="us")
    pay = stats.pay
    assert pay.currency == "USD"
    assert pay.periods == {"hourly": 1, "annual": 1}
    assert (pay.median, pay.p25, pay.p75) == (97_000, 93_500, 100_500)
    assert pay.predicted_only_count == 1 and pay.used_count == 2
    assert set(stats.evidence["pay.median"]) == {"hourly", "annual"}
    assert pay.note == "based on only 2 postings"


def test_single_posting() -> None:
    stats = stats_for([posting("only", low=600_000, high=800_000)])
    pay = stats.pay
    assert pay.median == pay.p25 == pay.p75 == 700_000
    assert pay.spread is None
    assert len(pay.distribution) == 1 and pay.distribution[0].posting_ids == ["only"]
    assert stats.confidence.demand == stats.confidence.pay == stats.confidence.outlook == "Low"


def test_all_postings_from_one_employer() -> None:
    names = ["Acme", "ACME", "acme  ", " Acme"]
    stats = stats_for([posting(f"p{i}", company=names[i % 4]) for i in range(12)])
    assert stats.distinct_employers == 1
    assert [(e.name, e.count) for e in stats.top_employers] == [("Acme", 12)]
    assert stats.outlook.points["distinct_employers"] == 0


def test_country_fallback_caps_every_confidence_at_low() -> None:
    postings = [posting(f"p{i}", company=f"Co {i}", low=600_000, high=900_000) for i in range(40)]
    normal = stats_for(postings)
    capped = stats_for(postings, attempt=3, fallback=True)
    assert (normal.confidence.demand, normal.confidence.pay, normal.confidence.outlook) == ("High", "High", "High")
    assert (capped.confidence.demand, capped.confidence.pay, capped.confidence.outlook,
            capped.confidence.skills) == ("Low", "Low", "Low", "Low")
    assert "country-wide" in capped.confidence.reasons["demand"]


# --- Pay period detection ----------------------------------------------------------------


def test_stated_period_beats_magnitude_when_plausible() -> None:
    # $15,000 looks monthly by size (US floor 20,000) but the ad says per year, and that is plausible.
    part_time = posting("pt", low=15_000, high=15_000, description="Part-time role, $15,000 per year")
    assert annualise(part_time, 20_000) == (15_000, "annual")


def test_implausible_stated_period_falls_back_to_magnitude() -> None:
    # "per hour" on 60,000 would mean 124.8M a year: ignore the text, use the size (annual).
    odd = posting("odd", low=60_000, high=60_000, description="Paid per hour worked, 60,000")
    assert annualise(odd, 20_000) == (60_000, "annual")


def test_monthly_and_daily_from_text() -> None:
    monthly = posting("m", low=45_000, high=45_000, description="₹45,000 per month plus benefits")
    daily = posting("d", low=450, high=450, title="Data Analyst (day rate)", description="£450 per day")
    assert annualise(monthly, 150_000) == (540_000, "monthly")
    assert annualise(daily, 15_000) == (117_000, "daily")


def test_period_text_ignores_annual_leave_and_conflicts() -> None:
    assert period_from_text("25 days annual leave, paid monthly") == "monthly"
    assert period_from_text("per hour or per year depending on contract") is None


def test_period_from_magnitude_bands() -> None:
    floor = 20_000
    assert [period_from_magnitude(v, floor) for v in (50, 500, 8_000, 90_000)] == [
        "hourly", "daily", "monthly", "annual"
    ]


def test_implausible_amounts_are_excluded_and_counted() -> None:
    stats = stats_for([posting("tiny", low=3, high=3), posting("ok", low=90_000, high=90_000)], country="us")
    assert stats.pay.excluded_implausible == 1 and stats.pay.used_count == 1
    assert stats.evidence["pay.excluded_implausible"] == ["tiny"]


# --- FX ------------------------------------------------------------------------------------


def test_conversion_only_when_asked_with_dated_rate() -> None:
    postings = [posting("a", low=1_000_000, high=1_000_000)]
    local = stats_for(postings)
    converted = stats_for(postings, currency="USD")
    rate = FX_PER_EUR["USD"] / FX_PER_EUR["INR"]
    assert local.pay.currency == "INR" and local.pay.fx is None
    assert converted.pay.currency == "USD"
    assert converted.pay.median == pytest.approx(1_000_000 * rate, rel=1e-6)
    [assumption] = currency_assumptions("in", "USD", converted)
    assert "INR to USD" in assumption and "2026-12-11" in assumption


def test_unknown_currency_stays_local_and_says_so() -> None:
    stats = stats_for([posting("a", low=1_000_000, high=1_000_000)], currency="JPY")
    assert stats.pay.currency == "INR"
    assert currency_assumptions("in", "JPY", stats) == [
        "Pay shown in INR (local currency); JPY requested but no dated rate for it."
    ]


# --- Demand ----------------------------------------------------------------------------------


def test_recency_buckets_and_boundaries() -> None:
    stats = stats_for([
        posting("d7", days_old=7), posting("d8", days_old=7.5), posting("d20", days_old=20),
        posting("d45", days_old=45), posting("none", days_old=None), posting("future", days_old=-1),
    ])
    rec = stats.recency
    assert (rec.le_7d, rec.le_14d, rec.le_30d, rec.older, rec.unknown_date) == (2, 3, 4, 1, 1)
    assert set(stats.evidence["recency.le_7d"]) == {"d7", "future"}
    assert rec.share_7d == pytest.approx(2 / 5)


def test_top_five_employers_ranked_with_ids() -> None:
    counts = zip("ABCDEFG", (5, 4, 4, 3, 2, 1, 1), strict=True)
    postings = [posting(f"{c}{i}", company=c) for c, n in counts for i in range(n)]
    postings.append(posting("anon", company=None))
    stats = stats_for(postings)
    assert [(e.name, e.count) for e in stats.top_employers] == [("A", 5), ("B", 4), ("C", 4), ("D", 3), ("E", 2)]
    assert stats.distinct_employers == 7 and stats.unknown_employer == 1
    assert stats.top_employers[0].posting_ids == [f"A{i}" for i in range(5)]


# --- Confidence -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("count", "kind", "expected"),
    [(30, "demand", "High"), (29, "demand", "Medium"), (10, "demand", "Medium"), (9, "demand", "Low"),
     (20, "pay", "High"), (19, "pay", "Medium"), (8, "pay", "Medium"), (7, "pay", "Low"),
     (30, "outlook", "High"), (9, "outlook", "Low")],
)
def test_confidence_thresholds(count: int, kind: Any, expected: str) -> None:
    assert confidence_for(count, kind)[0] == expected


def test_broadened_twice_caps_confidence() -> None:
    assert confidence_for(100, "demand", broadened_twice=True)[0] == "Low"


# --- Outlook rule and the low-evidence guard -----------------------------------------------------


@pytest.mark.parametrize(
    ("kept", "share", "employers", "spread", "expected", "points"),
    [
        (150, 0.6, 40, 1.8, "Hard to fill", 7),
        (100, 0.5, 9, None, "Competitive", 4),
        (40, 0.3, 12, None, "Competitive", 3),
        (40, 0.2, 12, 1.2, "Favourable", 2),
        (12, 0.1, 5, None, "Favourable", 0),
    ],
)
def test_outlook_points_and_rating(kept: int, share: float, employers: int, spread: float | None,
                                   expected: str, points: int) -> None:
    result = outlook_rating(kept, share, employers, spread, broadened=False, country_fallback=False)
    assert (result.rating, result.total_points, result.limited_data) == (expected, points, False)
    assert result.basis.startswith(f"{points}/7 demand points")


def test_guard_scarce_after_broadening_is_hard_to_fill() -> None:
    result = outlook_rating(7, 0.0, 3, None, broadened=True, country_fallback=False)
    assert result.rating == "Hard to fill" and result.limited_data
    assert result.basis == "Only 7 postings even after broadening; rating based on limited data"


def test_guard_country_fallback_is_hard_to_fill_even_with_many_postings() -> None:
    result = outlook_rating(29, 0.1, 5, None, broadened=True, country_fallback=True)
    assert result.rating == "Hard to fill"
    assert "country-wide postings used as a proxy" in result.basis and "limited data" in result.basis


def test_guard_never_defaults_to_favourable_without_broadening() -> None:
    result = outlook_rating(6, 0.0, 2, None, broadened=False, country_fallback=False)
    assert result.total_points == 0
    assert result.rating == "Competitive"
    assert result.basis == "Only 6 postings; rating based on limited data"


def test_guard_through_build_stats() -> None:
    stats = stats_for([posting(f"p{i}", company=f"Co {i}") for i in range(7)], attempt=2)
    assert stats.outlook.rating == "Hard to fill" and stats.confidence.outlook == "Low"


# --- Evidence coverage ---------------------------------------------------------------------------

# Raw fetched and deduped counts across attempts: traced through fetch_log instead.
UNTRACED = {"postings_fetched", "funnel.fetched", "funnel.unique"}


def numeric_paths(value: Any, prefix: str = "") -> list[tuple[str, float]]:
    """(path, number) for every number in the stats, skipping booleans and lists of ids."""
    if isinstance(value, bool):
        return []
    if isinstance(value, int | float):
        return [(prefix, value)]
    if isinstance(value, dict):
        return [p for k, v in value.items() for p in numeric_paths(v, f"{prefix}.{k}" if prefix else k)]
    if isinstance(value, list):
        return [p for i, v in enumerate(value) for p in numeric_paths(v, f"{prefix}.{i}")]
    return []


def test_every_number_is_traced_to_postings() -> None:
    postings = [
        posting(f"p{i}", days_old=i * 3, company=f"Co {i % 6}",
                low=500_000 + i * 20_000 if i % 3 else None, high=700_000 + i * 20_000 if i % 3 else None,
                predicted=i % 7 == 0)
        for i in range(25)
    ] + [posting("tiny", low=10, high=10), posting("nodate", days_old=None, company=None)]
    stats = stats_for(postings)
    ids = {p.id for p in postings}
    data = stats.model_dump(exclude={"evidence", "as_of", "confidence"})
    data["pay"].pop("fx")
    for bucket in data["pay"]["distribution"]:   # bucket edges are derived from the counted values
        bucket.pop("min"), bucket.pop("max")

    checked = 0
    for path, number in numeric_paths(data):
        rule_constants = ("outlook.points", "outlook.max_points", "outlook.rating_bands")  # the rule, not data
        if path in UNTRACED or number == 0 or path.startswith(rule_constants) or path == "outlook.total_points":
            continue
        assert path in stats.evidence, f"{path}={number} has no evidence"
        assert stats.evidence[path], f"{path} has empty evidence"
        assert set(stats.evidence[path]) <= ids
        checked += 1
    assert checked > 25


def test_ambiguous_ranges_are_excluded() -> None:
    # 20,000-2,00,000 mixes a monthly and an annual figure; a 1-7 lakh band is wide but one period.
    stats = stats_for([posting("mixed", low=20_000, high=200_000), posting("wide", low=100_000, high=700_000)])
    assert stats.pay.excluded_implausible == 1 and stats.evidence["pay.excluded_implausible"] == ["mixed"]
    assert stats.pay.median == 400_000


def test_each_disclosed_salary_is_annualised_per_posting() -> None:
    stats = stats_for([posting("hourly", low=45, high=55), posting("annual", low=85_000, high=95_000),
                       posting("tiny", low=3, high=3), posting("none")], country="us")
    by = stats.pay.by_posting
    assert (by["hourly"].period, by["hourly"].annual, by["hourly"].used) == ("hourly", 104_000, True)
    assert (by["annual"].period, by["annual"].annual) == ("annual", 90_000)
    assert (by["tiny"].period, by["tiny"].annual, by["tiny"].used) == (None, None, False)
    assert "none" not in by
    assert stats.evidence["pay.by_posting.hourly.annual"] == ["hourly"]


def test_outlook_carries_its_own_scale() -> None:
    result = outlook_rating(40, 0.3, 12, None, broadened=False, country_fallback=False)
    assert result.max_points == {"kept": 2, "share_7d": 2, "distinct_employers": 2, "pay_spread": 1}
    assert result.rating_bands == {"Favourable": [0, 2], "Competitive": [3, 4], "Hard to fill": [5, 7]}
    low, high = result.rating_bands[result.rating]
    assert low <= result.total_points <= high
