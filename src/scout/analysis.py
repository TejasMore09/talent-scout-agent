"""Pure functions over postings: no LLM, no I/O. Code computes every number.

Phase 2: title normalisation, the title pre-filter, dedupe, pay-disclosure counts and
the broaden decision. Phase 3: recency, employers, salary statistics, confidence, the
outlook rule, and `build_stats`, which records the posting ids behind every number.
Phase 4: relevance/overseas exclusion, the skill alias merge and counts, seniority share,
and the recommendations (title, salary band, lead skills).
"""

import re
import statistics
from collections import Counter
from collections.abc import Iterable, Mapping
from datetime import datetime, timedelta
from typing import Literal, TypeVar

from scout.config import (
    ANNUAL_PAY_FLOOR,
    COUNTRY_CURRENCY,
    FX_PER_EUR,
    FX_RATES_DATE,
    FX_RATES_SOURCE,
)
from scout.state import (
    Confidence,
    ConfidenceLevels,
    EmployerConcentration,
    EmployerCount,
    Funnel,
    FxConversion,
    MarketStats,
    OutlookAssessment,
    OutlookRating,
    PayStats,
    Posting,
    PostingAnalysis,
    PostingPay,
    RecencyStats,
    RecommendationStats,
    SalaryBucket,
    SeniorityLevel,
    SeniorityStats,
    SkillCount,
)

# Words that describe the level, not the job. Never searched; kept for analysis instead.
SENIORITY_WORDS = frozenset({
    "junior", "jr", "senior", "sr", "fresher", "freshers", "graduate", "trainee", "entry", "entry-level",
    "mid", "mid-level", "experienced", "i", "ii", "iii", "iv",
})
WORK_MODE_WORDS = frozenset({"remote", "hybrid", "onsite", "on-site", "wfh"})
# Multi-word phrases removed from titles before the single words above.
_LEVEL_PHRASES = re.compile(r"\b(entry[\s-]level|mid[\s-]level|work\s+from\s+home)\b", re.IGNORECASE)

# Role nouns shared by unrelated jobs: "Civil Engineer" and "Software Engineer" share only "engineer".
GENERIC_ROLE_NOUNS = frozenset({
    "engineer", "developer", "analyst", "manager", "specialist", "associate", "executive", "consultant",
    "officer", "lead", "intern", "scientist", "designer", "architect", "administrator",
})
STOP_WORDS = frozenset({"a", "an", "and", "or", "of", "the", "for", "in", "at", "with", "to", "level"})

_TOKEN = re.compile(r"[a-z0-9+#]+")


def tokens(text: str) -> list[str]:
    """Lowercase word tokens; punctuation splits words ("Sr." -> "sr", "C++" stays "c++")."""
    return _TOKEN.findall(text.lower())


# --- Search titles --------------------------------------------------------------


def strip_seniority_words(titles: Iterable[str]) -> list[str]:
    """Remove seniority and work-mode words from search titles, then dedupe (case-insensitive).

    "Remote Junior Software Engineer" -> "Software Engineer". Titles left empty are dropped.
    """
    cleaned: list[str] = []
    seen: set[str] = set()
    for title in titles:
        text = _LEVEL_PHRASES.sub(" ", title)
        words = [w for w in text.split() if _word_key(w) not in SENIORITY_WORDS | WORK_MODE_WORDS]
        result = " ".join(words).strip(" -–,/|()")
        key = result.lower()
        if result and key not in seen:
            seen.add(key)
            cleaned.append(result)
    return cleaned


def _word_key(word: str) -> str:
    """A word as compared against the seniority lists: lowercase, punctuation dropped, inner hyphens kept."""
    return re.sub(r"[^a-z0-9+#-]", "", word.lower()).strip("-")


def core_title(role: str) -> str | None:
    """The role's head noun as a broader search title, unless it is a generic noun.

    "Underwater Welder" -> "Welder"; "Software Engineer" -> None ("Engineer" would match anything).
    """
    words = role.split()
    if len(words) < 2 or words[-1].lower() in GENERIC_ROLE_NOUNS:
        return None
    return words[-1]


# --- Title pre-filter -----------------------------------------------------------


def required_words(variant: str) -> frozenset[str]:
    """The words a posting title must contain to count as this title variant.

    The distinguishing words, e.g. {"data"} for "Data Analyst" and {"software"} for "Software
    Engineer". A variant made only of generic nouns ("Engineer") falls back to those nouns.
    """
    words = [t for t in tokens(variant) if t not in SENIORITY_WORDS | WORK_MODE_WORDS | STOP_WORDS]
    distinguishing = [w for w in words if w not in GENERIC_ROLE_NOUNS]
    return frozenset(distinguishing or words)


def title_matches(title: str, variants: Iterable[str]) -> bool:
    """True if the title contains ALL required words of AT LEAST ONE variant (plurals allowed)."""
    title_tokens = set(tokens(title))
    for variant in variants:
        required = required_words(variant)
        if required and all(_has_word(title_tokens, word) for word in required):
            return True
    return False


def _has_word(title_tokens: set[str], word: str) -> bool:
    return word in title_tokens or f"{word}s" in title_tokens or f"{word}es" in title_tokens


# --- Dedupe ---------------------------------------------------------------------


def dedupe_postings(postings: Iterable[Posting]) -> list[Posting]:
    """Keep the first of each ad: same Adzuna id, or same (title, company, location) after normalising.

    The second key catches the same ad reposted under a new id or returned by two title searches.
    """
    kept: list[Posting] = []
    seen_ids: set[str] = set()
    seen_keys: set[tuple[str, str, str]] = set()
    for posting in postings:
        key = (" ".join(tokens(posting.title)), _norm(posting.company), _norm(posting.location))
        if posting.id in seen_ids or key in seen_keys:
            continue
        seen_ids.add(posting.id)
        seen_keys.add(key)
        kept.append(posting)
    return kept


def _norm(value: str | None) -> str:
    return " ".join(tokens(value or ""))


# --- Pay disclosure ---------------------------------------------------------------


def pay_disclosure_counts(postings: Iterable[Posting]) -> dict[str, int]:
    """How many postings disclose pay, have only Adzuna's estimate, or show none.

    Only `disclosed` postings ever feed pay statistics; estimates are counted, never used.
    """
    counts = {"total": 0, "disclosed": 0, "predicted_only": 0, "no_pay": 0}
    for posting in postings:
        counts["total"] += 1
        has_salary = posting.salary_min is not None or posting.salary_max is not None
        if has_salary and not posting.salary_is_predicted:
            counts["disclosed"] += 1
        elif has_salary:
            counts["predicted_only"] += 1
        else:
            counts["no_pay"] += 1
    return counts


def pay_note(counts: dict[str, int]) -> str:
    return (
        f"Pay: {counts['disclosed']} of {counts['total']} postings show pay; "
        f"{counts['predicted_only']} more have Adzuna estimates (not used)"
    )


# --- Broaden decision -------------------------------------------------------------

BroadenStep = Literal["titles", "location_and_days"]


def needs_broaden(kept: int, attempt: int, min_postings: int, max_retries: int) -> bool:
    """Broaden when too few postings were KEPT (after dedupe + title filter) and retries remain.

    `attempt` is the fetch attempt just finished (1 = first search), so at most `max_retries` broadens.
    """
    return kept < min_postings and attempt <= max_retries


def broaden_step(attempt: int) -> BroadenStep:
    """Fixed order: after attempt 1 try more titles; after attempt 2 widen location and dates."""
    return "titles" if attempt <= 1 else "location_and_days"


def needs_country_fallback(kept: int, attempt: int, min_postings: int, location: str) -> bool:
    """Still short after retry 2 widened the location: search the whole country in the same retry.

    Only for the attempt that followed the location step, and only if we are not country-wide already.
    """
    after_location_step = attempt >= 2 and broaden_step(attempt - 1) == "location_and_days"
    return after_location_step and bool(location) and kept < min_postings


def country_proxy_note(local_kept: int, city: str, region: str, country_name: str) -> str:
    """The label used in run notes and assumptions when country-wide postings stand in for the market."""
    places = city if not region or region.lower() == city.lower() else f"{city} or {region}"
    found = "No postings" if local_kept == 0 else f"Only {local_kept} postings"
    return f"{found} in {places}; brief uses {country_name}-wide postings as a proxy for this market"


def cap_confidence(level: Confidence, country_fallback: bool) -> Confidence:
    """Country-wide postings are a proxy, not this market: every insight is at most Low."""
    return "Low" if country_fallback else level


# =============================================================================
# Phase 3: market statistics
# =============================================================================


T = TypeVar("T")


class Evidence:
    """Records the posting ids behind each number as the number is computed.

    `count(path, ids)` returns len(ids); `value(path, x, ids)` returns x. Both store ids under path,
    so a number cannot be produced without its evidence.
    """

    def __init__(self) -> None:
        self.paths: dict[str, list[str]] = {}

    def count(self, path: str, ids: list[str]) -> int:
        self.paths[path] = list(ids)
        return len(ids)

    def value(self, path: str, value: T, ids: list[str]) -> T:
        if value is not None:
            self.paths[path] = list(ids)
        return value


# --- Demand ----------------------------------------------------------------------


def recency_stats(postings: list[Posting], as_of: datetime, ev: Evidence) -> RecencyStats:
    """Cumulative buckets (<=7d within <=14d within <=30d), plus older and unknown dates.

    Future-dated ads (clock skew) count as fresh.
    """
    def ids_within(days: int) -> list[str]:
        return [p.id for p in postings if p.created is not None and as_of - p.created <= timedelta(days=days)]

    dated = [p.id for p in postings if p.created is not None]
    le_7d = ids_within(7)
    older = [p.id for p in postings if p.created is not None and as_of - p.created > timedelta(days=30)]
    share = len(le_7d) / len(dated) if dated else 0.0
    return RecencyStats(
        le_7d=ev.count("recency.le_7d", le_7d),
        le_14d=ev.count("recency.le_14d", ids_within(14)),
        le_30d=ev.count("recency.le_30d", ids_within(30)),
        older=ev.count("recency.older", older),
        unknown_date=ev.count("recency.unknown_date", [p.id for p in postings if p.created is None]),
        share_7d=ev.value("recency.share_7d", round(share, 4), dated) if dated else 0.0,
    )


def employer_key(name: str) -> str:
    """Employers compared case- and space-insensitively ("ACME  Ltd" == "acme ltd")."""
    return " ".join(name.lower().split())


def employer_stats(postings: list[Posting], ev: Evidence, top_n: int = 5) -> tuple[list[EmployerCount], int, int]:
    """(top employers with counts, distinct employers, postings with no employer name)."""
    groups: dict[str, tuple[str, list[str]]] = {}
    unknown: list[str] = []
    for posting in postings:
        if not posting.company or not posting.company.strip():
            unknown.append(posting.id)
            continue
        key = employer_key(posting.company)
        _, ids = groups.setdefault(key, (posting.company.strip(), []))  # first spelling seen is the name
        ids.append(posting.id)
    ranked = sorted(groups.values(), key=lambda item: (-len(item[1]), item[0].lower()))
    top = [
        EmployerCount(name=name, count=ev.count(f"top_employers.{i}.count", ids), posting_ids=ids)
        for i, (name, ids) in enumerate(ranked[:top_n])
    ]
    named = [pid for _, ids in groups.values() for pid in ids]
    distinct = ev.value("distinct_employers", len(groups), named) if groups else 0
    return top, distinct, ev.count("unknown_employer", unknown)


# --- Pay -------------------------------------------------------------------------

Period = Literal["hourly", "daily", "monthly", "annual"]
PERIOD_MULTIPLIER: dict[Period, int] = {"hourly": 2080, "daily": 260, "monthly": 12, "annual": 1}

_NOT_PAY = re.compile(r"\bannual\s+(leave|bonus|review|holidays?|appraisal)\b")
_PERIOD_TEXT: list[tuple[Period, re.Pattern[str]]] = [
    ("hourly", re.compile(r"\b(per|an|a)\s+hour\b|/\s*(hr|hour)\b|\bhourly\b|\bp/h\b")),
    ("daily", re.compile(r"\b(per|a)\s+day\b|/\s*day\b|\bdaily\s+rate\b|\bday\s+rate\b|\bp/d\b")),
    ("monthly", re.compile(r"\b(per|a)\s+month\b|/\s*(month|mo|mth)\b|\bmonthly\b|\bper\s+mensem\b")),
    ("annual", re.compile(r"\b(per|a)\s+(year|annum)\b|/\s*(yr|year|annum)\b|\bannual(ly)?\b"
                          r"|\bp\.a\.|\blpa\b|\blakhs?\b")),
]


MAX_RANGE_RATIO = 8  # a range wider than max/min = 8 likely mixes periods (e.g. "20,000-2,00,000")


def midpoint(posting: Posting) -> float | None:
    """(min + max) / 2, or whichever single value exists."""
    values = [v for v in (posting.salary_min, posting.salary_max) if v is not None and v > 0]
    return sum(values) / len(values) if values else None


def is_ambiguous_range(posting: Posting) -> bool:
    """True if min and max are too far apart to be one period: its midpoint would be meaningless."""
    low, high = posting.salary_min, posting.salary_max
    return low is not None and high is not None and low > 0 and high / low > MAX_RANGE_RATIO


def period_from_text(text: str) -> Period | None:
    """The pay period the ad states, if exactly one period is mentioned."""
    cleaned = _NOT_PAY.sub(" ", text.lower())
    found = {period for period, pattern in _PERIOD_TEXT if pattern.search(cleaned)}
    return found.pop() if len(found) == 1 else None


def period_from_magnitude(amount: float, floor: float) -> Period:
    """Guess the period from size, relative to the country's annual pay floor."""
    if amount < floor / 100:
        return "hourly"
    if amount < floor / 12:
        return "daily"
    if amount < floor:
        return "monthly"
    return "annual"


def is_plausible_annual(amount: float, floor: float) -> bool:
    return floor / 2 <= amount <= floor * 100


def annualise(posting: Posting, floor: float) -> tuple[float, Period] | None:
    """Annual pay for a disclosed salary, or None if the range is ambiguous or implausible either way.

    The ad's own words win when they give a plausible result; otherwise the size decides.
    """
    amount = midpoint(posting)
    if amount is None or is_ambiguous_range(posting):
        return None
    stated = period_from_text(f"{posting.title} {posting.description}")
    for period in (stated, period_from_magnitude(amount, floor)):
        if period is not None and is_plausible_annual(amount * PERIOD_MULTIPLIER[period], floor):
            return amount * PERIOD_MULTIPLIER[period], period
    return None


def quartiles(values: list[float]) -> tuple[float, float, float]:
    """(P25, median, P75), inclusive method. One value gives the same number three times."""
    if len(values) == 1:
        return values[0], values[0], values[0]
    q1, q2, q3 = statistics.quantiles(values, n=4, method="inclusive")
    return q1, q2, q3


def salary_buckets(pairs: list[tuple[str, float]], ev: Evidence, buckets: int = 6) -> list[SalaryBucket]:
    """Equal-width histogram over the annual values; the last bucket includes its upper edge."""
    if not pairs:
        return []
    low, high = min(v for _, v in pairs), max(v for _, v in pairs)
    if low == high:
        ids = [pid for pid, _ in pairs]
        return [SalaryBucket(min=low, max=high, count=ev.count("pay.distribution.0.count", ids), posting_ids=ids)]
    width = (high - low) / buckets
    result = []
    for i in range(buckets):
        start, end = low + i * width, low + (i + 1) * width
        ids = [pid for pid, v in pairs if start <= v < end or (i == buckets - 1 and v == high)]
        result.append(SalaryBucket(min=round(start, 2), max=round(end, 2),
                                   count=ev.count(f"pay.distribution.{i}.count", ids), posting_ids=ids))
    return result


def fx_conversion(local: str, requested: str | None) -> FxConversion | None:
    """A dated conversion if the user asked for another currency we have a rate for."""
    if not requested or requested == local or local not in FX_PER_EUR or requested not in FX_PER_EUR:
        return None
    return FxConversion(
        from_currency=local, to_currency=requested, rate=FX_PER_EUR[requested] / FX_PER_EUR[local],
        rate_date=FX_RATES_DATE, source=FX_RATES_SOURCE,
    )


def pay_stats(postings: list[Posting], country: str, requested_currency: str | None, ev: Evidence) -> PayStats:
    """Disclosed salaries only, annualised, in local currency (or converted if the user asked)."""
    local = COUNTRY_CURRENCY.get(country, "")
    floor = ANNUAL_PAY_FLOOR.get(country, 20_000)
    fx = fx_conversion(local, requested_currency)
    rate = fx.rate if fx else 1.0

    has_pay = [p for p in postings if midpoint(p) is not None]
    disclosed = [p for p in has_pay if not p.salary_is_predicted]
    predicted = [p for p in has_pay if p.salary_is_predicted]
    no_pay = [p.id for p in postings if midpoint(p) is None]

    used: list[tuple[str, float]] = []
    periods: dict[str, list[str]] = {}
    excluded: list[str] = []
    by_posting: dict[str, PostingPay] = {}
    for posting in disclosed:
        result = annualise(posting, floor)
        if result is None:
            excluded.append(posting.id)
            by_posting[posting.id] = PostingPay(period=None, annual=None, used=False)
            continue
        annual, period = result
        used.append((posting.id, annual * rate))
        periods.setdefault(period, []).append(posting.id)
        by_posting[posting.id] = PostingPay(
            period=period, used=True,
            annual=ev.value(f"pay.by_posting.{posting.id}.annual", round(annual * rate, 2), [posting.id]),
        )

    used_ids = [pid for pid, _ in used]
    all_ids = [p.id for p in postings]
    median = p25 = p75 = spread = None
    if used:
        q1, q2, q3 = quartiles(sorted(v for _, v in used))
        p25 = ev.value("pay.p25", round(q1, 2), used_ids)
        median = ev.value("pay.median", round(q2, 2), used_ids)
        p75 = ev.value("pay.p75", round(q3, 2), used_ids)
        if len(used) >= 2 and q1 > 0:
            spread = ev.value("pay.spread", round(q3 / q1, 3), used_ids)
    share = len(disclosed) / len(postings) if postings else 0.0
    return PayStats(
        currency=fx.to_currency if fx else local,
        disclosed_count=ev.count("pay.disclosed_count", [p.id for p in disclosed]),
        predicted_only_count=ev.count("pay.predicted_only_count", [p.id for p in predicted]),
        no_pay_count=ev.count("pay.no_pay_count", no_pay),
        disclosure_share=ev.value("pay.disclosure_share", round(share, 4), all_ids) if postings else 0.0,
        used_count=ev.count("pay.used_count", used_ids),
        excluded_implausible=ev.count("pay.excluded_implausible", excluded),
        periods={period: ev.count(f"pay.periods.{period}", ids) for period, ids in periods.items()},
        median=median, p25=p25, p75=p75, spread=spread,
        distribution=salary_buckets(used, ev),
        fx=fx,
        note=f"based on only {len(used)} postings" if 0 < len(used) < PAY_MEDIUM else (
            "no disclosed pay" if not used else None),
        by_posting=by_posting,
    )


# --- Confidence ------------------------------------------------------------------

ConfidenceKind = Literal["demand", "pay", "skills", "outlook"]
PAY_HIGH, PAY_MEDIUM = 20, 8          # disclosed salaries (PLAN §6)
COUNT_HIGH, COUNT_MEDIUM = 30, 10     # postings, for demand / skills / outlook (PLAN §6)


def confidence_for(count: int, kind: ConfidenceKind, broadened_twice: bool = False,
                   country_fallback: bool = False) -> tuple[Confidence, str]:
    """(level, reason). High/Medium/Low by evidence count; Low if broadened twice or country fallback."""
    high, medium = (PAY_HIGH, PAY_MEDIUM) if kind == "pay" else (COUNT_HIGH, COUNT_MEDIUM)
    unit = "disclosed salaries" if kind == "pay" else "postings"
    if country_fallback:
        return "Low", f"{count} {unit}, but country-wide postings stand in for the local market"
    if broadened_twice:
        return "Low", f"{count} {unit}, but the search had to be broadened twice"
    if count >= high:
        return "High", f"{count} {unit} (High needs {high}+)"
    if count >= medium:
        return "Medium", f"{count} {unit} (Medium needs {medium}-{high - 1})"
    return "Low", f"only {count} {unit} (fewer than {medium})"


# --- Outlook (demand-side heuristic; candidate supply is not measured) -----------------

LIMITED_POSTINGS = 10
OUTLOOK_MAX_POINTS = {"kept": 2, "share_7d": 2, "distinct_employers": 2, "pay_spread": 1}
RATING_BANDS: dict[OutlookRating, list[int]] = {"Favourable": [0, 2], "Competitive": [3, 4], "Hard to fill": [5, 7]}


def outlook_points(kept: int, share_7d: float, distinct_employers: int, pay_spread: float | None) -> dict[str, int]:
    """Demand points per signal: more, fresher, wider demand and wider pay spread = harder to hire."""
    return {
        "kept": 2 if kept >= 100 else 1 if kept >= 30 else 0,
        "share_7d": 2 if share_7d >= 0.5 else 1 if share_7d >= 0.25 else 0,
        "distinct_employers": 2 if distinct_employers >= 30 else 1 if distinct_employers >= 10 else 0,
        "pay_spread": 1 if pay_spread is not None and pay_spread >= 1.5 else 0,
    }


def outlook_rating(kept: int, share_7d: float, distinct_employers: int, pay_spread: float | None,
                   broadened: bool, country_fallback: bool) -> OutlookAssessment:
    """Favourable (0-2 points) / Competitive (3-4) / Hard to fill (5-7), with a low-evidence guard.

    Guard: with fewer than 10 postings, or country-wide postings as a proxy, a low score is a sign of
    scarce data, not an easy market. If the search had to broaden, demand is scarce and specialised:
    "Hard to fill". Otherwise the rating is never better than "Competitive". Both say "limited data".
    """
    points = outlook_points(kept, share_7d, distinct_employers, pay_spread)
    total = sum(points.values())
    rating = next(r for r, (low, high) in RATING_BANDS.items() if low <= total <= high)
    limited = kept < LIMITED_POSTINGS or country_fallback
    if not limited:
        spread = f"P75 is {pay_spread:.2f}x P25" if pay_spread is not None else "no pay spread (too little pay data)"
        basis = (f"{total}/7 demand points: {kept} postings, {share_7d:.0%} posted in the last 7 days, "
                 f"{distinct_employers} employers, {spread}")
    elif broadened or country_fallback:
        rating = "Hard to fill"
        where = " (country-wide postings used as a proxy)" if country_fallback else ""
        basis = f"Only {kept} postings even after broadening{where}; rating based on limited data"
    else:
        rating = "Competitive" if rating == "Favourable" else rating
        basis = f"Only {kept} postings; rating based on limited data"
    return OutlookAssessment(
        rating=rating, total_points=total, points=points,
        signals={"kept": kept, "share_7d": share_7d, "distinct_employers": distinct_employers,
                 "pay_spread": pay_spread},
        limited_data=limited, basis=basis,
        max_points=dict(OUTLOOK_MAX_POINTS), rating_bands={k: list(v) for k, v in RATING_BANDS.items()},
    )


# =============================================================================
# Phase 4: relevance, skills, seniority, recommendations
# =============================================================================

# --- Seniority ---------------------------------------------------------------------

_LEVEL_WORDS: dict[SeniorityLevel, frozenset[str]] = {
    "intern": frozenset({"intern", "interns", "internship", "trainee", "apprentice"}),
    "junior": frozenset({"junior", "jr", "fresher", "freshers", "graduate", "grad", "entry", "entry-level",
                         "beginner", "associate"}),
    "mid": frozenset({"mid", "mid-level", "intermediate", "experienced"}),
    "senior": frozenset({"senior", "sr", "lead", "principal", "staff", "head", "expert"}),
}


def level_for_word(text: str) -> SeniorityLevel | None:
    """Map the user's seniority words to a level ("fresher" -> junior, "lead" -> senior); None if unknown."""
    words = {_word_key(w) for w in _LEVEL_PHRASES.sub(lambda m: m.group(0).replace(" ", "-"), text).split()}
    for level in ("intern", "junior", "senior", "mid"):
        if words & _LEVEL_WORDS[level]:
            return level
    return None


def seniority_from_title(title: str) -> SeniorityLevel:
    """Code fallback when the LLM gave no answer: read the level from title words only."""
    level = level_for_word(title.replace("-", " ").replace("Sr.", "Sr"))
    return "junior" if level is None and re.search(r"\b(I|1)\b", title) else (level or "unknown")


def fallback_analysis(posting: Posting) -> PostingAnalysis:
    """Used when the LLM fails or skips a posting: it passed the title filter, so count it as
    relevant and in-country; level from the title; no skills read."""
    return PostingAnalysis(id=posting.id, relevant=True, overseas=False,
                           seniority_level=seniority_from_title(posting.title), skills=[], source="code")


# --- Relevance -----------------------------------------------------------------------


def split_by_relevance(postings: list[Posting], analysis: Mapping[str, PostingAnalysis] | None
                       ) -> tuple[list[Posting], list[str], list[str]]:
    """(postings to compute stats on, overseas ids, not-relevant ids). Unanalysed postings count as relevant."""
    if analysis is None:
        return postings, [], []
    kept, overseas, unrelated = [], [], []
    for posting in postings:
        item = analysis.get(posting.id)
        if item is not None and item.overseas:
            overseas.append(posting.id)
        elif item is not None and not item.relevant:
            unrelated.append(posting.id)
        else:
            kept.append(posting)
    return kept, overseas, unrelated


# --- Skills ----------------------------------------------------------------------------

# Spellings of the same skill, keyed by normalised spelling -> canonical name.
SKILL_ALIASES: dict[str, str] = {
    "ms excel": "Excel", "microsoft excel": "Excel", "advanced excel": "Excel", "excel": "Excel",
    "powerbi": "Power BI", "power bi": "Power BI", "microsoft power bi": "Power BI", "ms power bi": "Power BI",
    "js": "JavaScript", "javascript": "JavaScript", "ts": "TypeScript", "typescript": "TypeScript",
    "k8s": "Kubernetes", "kubernetes": "Kubernetes",
    "postgres": "PostgreSQL", "postgresql": "PostgreSQL", "postgre sql": "PostgreSQL",
    "react": "React", "react.js": "React", "reactjs": "React", "react js": "React",
    "node": "Node.js", "node.js": "Node.js", "nodejs": "Node.js", "node js": "Node.js",
    "gcp": "Google Cloud", "google cloud platform": "Google Cloud", "google cloud": "Google Cloud",
    "aws": "AWS", "amazon web services": "AWS", "azure": "Azure", "microsoft azure": "Azure",
    "ml": "Machine Learning", "machine learning": "Machine Learning",
    "ai": "AI", "artificial intelligence": "AI", "genai": "Generative AI", "generative ai": "Generative AI",
    "llm": "LLMs", "llms": "LLMs", "large language models": "LLMs",
    "sql": "SQL", "mysql": "MySQL", "ms sql": "SQL Server", "mssql": "SQL Server", "sql server": "SQL Server",
    "python": "Python", "python3": "Python", "golang": "Go", "go": "Go", "c#": "C#", "c++": "C++",
    "tableau": "Tableau", "git": "Git", "github": "GitHub", "docker": "Docker",
    "ci/cd": "CI/CD", "cicd": "CI/CD", "ci cd": "CI/CD",
    "rest": "REST APIs", "rest api": "REST APIs", "rest apis": "REST APIs", "restful apis": "REST APIs",
    "statistics": "Statistics", "statistical analysis": "Statistics",
    "data visualisation": "Data Visualization", "data visualization": "Data Visualization",
    "mig": "MIG welding", "mig welding": "MIG welding", "tig": "TIG welding", "tig welding": "TIG welding",
    "arc welding": "Arc welding", "smaw": "Arc welding", "gtaw": "TIG welding", "gmaw": "MIG welding",
}
MAX_SKILL_LENGTH = 40


def skill_key(raw: str) -> str:
    """Normalised spelling: lowercase, single spaces, surrounding punctuation removed."""
    return " ".join(raw.lower().strip(" .,;:-*•\"'()").split())


def canonical_skill_names(analyses: Iterable[PostingAnalysis]) -> dict[str, str]:
    """Normalised spelling -> display name: the alias if known, else the most common spelling seen."""
    spellings: dict[str, Counter[str]] = {}
    for item in analyses:
        for raw in item.skills:
            key = skill_key(raw)
            if key and len(key) <= MAX_SKILL_LENGTH:
                spellings.setdefault(SKILL_ALIASES.get(key, key), Counter())[raw.strip()] += 1
    names = {}
    for key, counter in spellings.items():
        names[key] = key if key in SKILL_ALIASES.values() else display_spelling(counter)
    return names


def display_spelling(spellings: Counter[str]) -> str:
    """Most common spelling, preferring one with capitals ("Reporting" over "reporting"); an
    all-lowercase name gets a capital first letter ("data governance" -> "Data governance")."""
    best = max(spellings, key=lambda s: (spellings[s], s != s.lower(), s))
    return best if best != best.lower() else best[:1].upper() + best[1:]


def merge_skill_aliases(analyses: list[PostingAnalysis]) -> list[PostingAnalysis]:
    """Each posting's skills under their canonical names, each skill once per posting."""
    names = canonical_skill_names(analyses)
    merged = []
    for item in analyses:
        seen: list[str] = []
        for raw in item.skills:
            key = skill_key(raw)
            name = names.get(SKILL_ALIASES.get(key, key))
            if name and name not in seen:
                seen.append(name)
        merged.append(item.model_copy(update={"skills": seen}))
    return merged


# Skills that are too vague to act on unless a specific tool is named (they are dropped).
VAGUE_SKILLS = frozenset({
    "ai", "artificial intelligence", "reporting", "reports", "analytics", "analysis", "cloud", "cloud computing",
    "communication", "communication skills", "problem solving", "problem-solving", "teamwork", "team player",
    "leadership", "stakeholder management", "attention to detail", "time management", "critical thinking",
    "interpersonal skills", "multitasking", "computer skills", "technical skills", "documentation", "research",
    "presentation skills", "collaboration", "adaptability", "self-motivated", "it", "technology", "programming",
    "coding", "software", "data", "management",
})
# Words that only qualify a skill ("strong SQL", "advanced Excel") and never make it concrete.
SKILL_MODIFIERS = frozenset({"skills", "skill", "knowledge", "experience", "basic", "advanced", "strong", "good",
                             "excellent", "proficiency", "expertise", "domain", "industry", "work"})
# Role words that mean the same work: "Software Development" restates "Software Engineer".
ROLE_SYNONYMS: dict[str, frozenset[str]] = {
    "engineer": frozenset({"development", "developer", "programming", "coding", "engineering"}),
    "developer": frozenset({"development", "engineer", "engineering", "programming", "coding"}),
}


def _same_word(a: str, b: str) -> bool:
    """Same word up to its ending: "welder"~"welding", "analyst"~"analytics" (both 6+ letters, same first 4),
    or a plural. Short words must match exactly, so "data" never matches "database"."""
    if a == b or a in (f"{b}s", f"{b}es") or b in (f"{a}s", f"{a}es"):
        return True
    return len(a) >= 6 and len(b) >= 6 and a[:4] == b[:4]


def role_words(titles: Iterable[str]) -> set[str]:
    """Words of the searched titles (no seniority or work-mode words), plus same-work synonyms."""
    words = {w for title in titles for w in tokens(title)
             if w not in SENIORITY_WORDS | WORK_MODE_WORDS | STOP_WORDS}
    for word in list(words):
        words |= ROLE_SYNONYMS.get(word, frozenset())
    return words


def restates_role(skill: str, words: set[str]) -> bool:
    """True if every word of the skill is a role word: "Data Analytics" for a Data Analyst, "Welding" for a
    Welder. "TIG welding" or "Power BI" name something concrete, so they are kept."""
    skill_words = [w for w in tokens(skill) if w not in STOP_WORDS | SKILL_MODIFIERS]
    return bool(skill_words) and all(any(_same_word(w, r) for r in words) for w in skill_words)


def is_vague_skill(skill: str) -> bool:
    return skill_key(skill) in VAGUE_SKILLS


def filter_skills(analyses: list[PostingAnalysis], titles: Iterable[str]
                  ) -> tuple[list[PostingAnalysis], list[str]]:
    """Keep concrete skills only. Returns (analyses with filtered skills, names dropped, most common first)."""
    words = role_words(titles)
    dropped: Counter[str] = Counter()
    kept = []
    for item in analyses:
        keep = []
        for skill in item.skills:
            if restates_role(skill, words) or is_vague_skill(skill):
                dropped[skill] += 1
            else:
                keep.append(skill)
        kept.append(item.model_copy(update={"skills": keep}))
    return kept, [name for name, _ in dropped.most_common()]


def skill_stats(postings: list[Posting], analysis: Mapping[str, PostingAnalysis], ev: Evidence,
                top_n: int = 10) -> tuple[list[SkillCount], int]:
    """(top skills with counts, postings with at least one skill). Counted once per posting."""
    by_skill: dict[str, list[str]] = {}
    with_skills: list[str] = []
    for posting in postings:
        item = analysis.get(posting.id)
        if item is None or not item.skills:
            continue
        with_skills.append(posting.id)
        for skill in dict.fromkeys(item.skills):
            by_skill.setdefault(skill, []).append(posting.id)
    employer_of = {p.id: employer_key(p.company) if p.company and p.company.strip() else "(unknown)"
                   for p in postings}

    def employers(ids: list[str]) -> int:
        return len({employer_of[pid] for pid in ids})

    # Ranked by distinct employers first: one employer's 12 ads must not make the "top skill".
    ranked = sorted(by_skill.items(), key=lambda kv: (-employers(kv[1]), -len(kv[1]), kv[0].lower()))[:top_n]
    total = len(postings)
    top = []
    for i, (skill, ids) in enumerate(ranked):
        count = ev.count(f"skills.{i}.count", ids)
        top.append(SkillCount(skill=skill, count=count,
                              employers=ev.value(f"skills.{i}.employers", employers(ids), ids),
                              share=ev.value(f"skills.{i}.share", round(count / total, 4), ids),
                              posting_ids=ids))
    return top, ev.count("postings_with_skills", with_skills)


# --- Seniority share ---------------------------------------------------------------------


def seniority_stats(postings: list[Posting], analysis: Mapping[str, PostingAnalysis], requested: str | None,
                    ev: Evidence) -> SeniorityStats | None:
    """Share of relevant postings at the level the user asked for (None if no level was asked)."""
    level = level_for_word(requested) if requested else None
    if level is None or not postings:
        return None
    by_level: dict[str, list[str]] = {name: [] for name in ("intern", "junior", "mid", "senior", "unknown")}
    for posting in postings:
        item = analysis.get(posting.id)
        found = item.seniority_level if item else seniority_from_title(posting.title)
        by_level[found].append(posting.id)
    matched = by_level[level]
    counts = {name: ev.count(f"seniority.counts.{name}", ids) for name, ids in by_level.items()}
    share = round(len(matched) / len(postings), 4)
    return SeniorityStats(
        requested=requested or "", level=level, counts=counts,
        matched=ev.count("seniority.matched", matched),
        share_requested=ev.value("seniority.share_requested", share, matched) if matched else 0.0,
    )


# --- Employer concentration -------------------------------------------------------------------

CONCENTRATION_SHARE = 0.20  # one employer above this share of relevant postings skews every count


def employer_concentration(top: list[EmployerCount], relevant: int, ev: Evidence) -> EmployerConcentration | None:
    """The top employer, if it posted more than 20% of the relevant postings."""
    if not top or not relevant or top[0].count / relevant <= CONCENTRATION_SHARE:
        return None
    lead = top[0]
    share = round(lead.count / relevant, 4)
    return EmployerConcentration(name=lead.name, count=ev.count("employer_concentration.count", lead.posting_ids),
                                 share=ev.value("employer_concentration.share", share, lead.posting_ids))


# --- Recommendations ------------------------------------------------------------------------

_TITLE_SUFFIX = re.compile(r"\s*([-–—|:]|\(|\[|,).*$")


def normalise_title(title: str) -> str:
    """"Sr. Data Analyst - Bangalore (Hybrid)" -> "Data Analyst": seniority words and suffixes removed."""
    cut = _TITLE_SUFFIX.sub("", title).strip() or title
    stripped = strip_seniority_words([cut])
    return " ".join((stripped[0] if stripped else cut).split())


def recommended_title(postings: list[Posting], ev: Evidence) -> tuple[str | None, int]:
    """The most common normalised title; ties go to the shorter title, then alphabetical."""
    groups: dict[str, tuple[Counter[str], list[str]]] = {}
    for posting in postings:
        name = normalise_title(posting.title)
        spellings, ids = groups.setdefault(name.lower(), (Counter(), []))
        spellings[name] += 1
        ids.append(posting.id)
    if not groups:
        return None, 0
    key = min(groups, key=lambda k: (-len(groups[k][1]), len(k), k))
    spellings, ids = groups[key]
    return spellings.most_common(1)[0][0], ev.count("recommendation.job_title_count", ids)


def round_band(low: float, high: float, currency: str) -> tuple[float, float, str]:
    """Round P25-P75 for a job ad: INR in lakhs (one decimal), others to 1k (5k above 100k)."""
    if currency == "INR":
        lo, hi = round(low / 1e5, 1), round(high / 1e5, 1)
        text = f"INR {lo:.1f} lakh" if lo == hi else f"INR {lo:.1f}–{hi:.1f} lakh"
        return lo * 1e5, hi * 1e5, f"{text} per year"
    step = 5_000 if high >= 100_000 else 1_000
    lo, hi = round(low / step) * step, round(high / step) * step
    text = f"{currency} {lo / 1000:,.0f}k" if lo == hi else f"{currency} {lo / 1000:,.0f}k–{hi / 1000:,.0f}k"
    return float(lo), float(hi), f"{text} per year"


def recommendation_stats(postings: list[Posting], pay: PayStats, pay_confidence: Confidence,
                         skills: list[SkillCount], ev: Evidence) -> RecommendationStats:
    """Title, salary band and lead skills, all from computed numbers (the LLM only copies them)."""
    title, title_count = recommended_title(postings, ev)
    low = high = band = None
    if pay.p25 is not None and pay.p75 is not None:
        used_ids = ev.paths.get("pay.median", [])
        low, high, band = round_band(pay.p25, pay.p75, pay.currency)
        ev.value("recommendation.salary_low", low, used_ids)
        ev.value("recommendation.salary_high", high, used_ids)
        if pay_confidence == "Low":
            band += f" (low confidence: {pay.used_count} postings)"
    lead = [s.skill for s in skills if s.count >= 2][:5]
    return RecommendationStats(job_title=title, job_title_count=title_count, salary_band=band,
                               salary_low=low, salary_high=high, lead_skills=lead)


# --- All stats ---------------------------------------------------------------------


def funnel_line(funnel: Funnel) -> str:
    """The one funnel every count in the brief comes from."""
    return (f"{funnel.fetched} fetched → {funnel.unique} unique → {funnel.after_title_filter} after title filter → "
            f"{funnel.analysed} analysed → {funnel.relevant} relevant (excluded: {funnel.excluded_overseas} overseas, "
            f"{funnel.excluded_not_relevant} not relevant)")


def build_stats(postings: list[Posting], country: str, requested_currency: str | None, as_of: datetime,
                fetch_attempt: int, country_fallback: bool, postings_fetched: int,
                analysis: Mapping[str, PostingAnalysis] | None = None,
                requested_seniority: str | None = None, postings_unique: int | None = None) -> MarketStats:
    """Every number for the brief, each with the posting ids behind it (MarketStats.evidence).

    With `analysis` (Phase 4), overseas and not-relevant postings are excluded from every stat
    and counted; without it, all kept postings are used.
    """
    ev = Evidence()
    kept_ids = [p.id for p in postings]
    analysed_ids = [p.id for p in postings if analysis is not None and p.id in analysis]
    postings, overseas, unrelated = split_by_relevance(postings, analysis)
    all_ids = [p.id for p in postings]
    relevant = ev.count("postings_relevant", all_ids)
    recency = recency_stats(postings, as_of, ev)
    top, distinct, unknown = employer_stats(postings, ev)
    pay = pay_stats(postings, country, requested_currency, ev)
    skills, with_skills = skill_stats(postings, analysis or {}, ev)

    broadened = fetch_attempt > 1
    twice = fetch_attempt - 1 >= 2
    demand, demand_why = confidence_for(relevant, "demand", twice, country_fallback)
    pay_level, pay_why = confidence_for(pay.used_count, "pay", twice, country_fallback)
    skills_level, skills_why = confidence_for(with_skills, "skills", twice, country_fallback)
    outlook_level, outlook_why = confidence_for(relevant, "outlook", twice, country_fallback)
    outlook = outlook_rating(relevant, recency.share_7d, distinct, pay.spread, broadened, country_fallback)
    for name in ("kept", "share_7d", "distinct_employers", "pay_spread"):
        source = {"kept": "postings_relevant", "share_7d": "recency.share_7d",
                  "distinct_employers": "distinct_employers", "pay_spread": "pay.spread"}[name]
        if source in ev.paths:
            ev.paths[f"outlook.signals.{name}"] = ev.paths[source]

    return MarketStats(
        as_of=as_of, postings_fetched=postings_fetched, postings_relevant=relevant,
        recency=recency, top_employers=top, distinct_employers=distinct, unknown_employer=unknown, pay=pay,
        confidence=ConfidenceLevels(
            demand=demand, pay=pay_level, skills=skills_level, outlook=outlook_level,
            reasons={"demand": demand_why, "pay": pay_why, "skills": skills_why, "outlook": outlook_why},
        ),
        outlook=outlook,
        excluded_overseas=ev.count("excluded_overseas", overseas),
        excluded_not_relevant=ev.count("excluded_not_relevant", unrelated),
        funnel=Funnel(
            fetched=postings_fetched,
            unique=postings_unique if postings_unique is not None else len(kept_ids),
            after_title_filter=ev.count("funnel.after_title_filter", kept_ids),
            analysed=ev.count("funnel.analysed", analysed_ids),
            relevant=ev.count("funnel.relevant", all_ids),
            excluded_overseas=ev.count("funnel.excluded_overseas", overseas),
            excluded_not_relevant=ev.count("funnel.excluded_not_relevant", unrelated),
        ),
        employer_concentration=employer_concentration(top, relevant, ev),
        skills=skills, postings_with_skills=with_skills,
        seniority=seniority_stats(postings, analysis or {}, requested_seniority, ev),
        recommendation=recommendation_stats(postings, pay, pay_level, skills, ev),
        evidence=ev.paths,
    )