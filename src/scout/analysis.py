"""Pure functions over postings: no LLM, no I/O. Code computes every number.

Phase 2: title normalisation, the title pre-filter, dedupe, pay-disclosure counts and
the broaden decision. Phase 3 adds recency, employers and salary statistics here.
"""

import re
from collections.abc import Iterable
from typing import Literal

from scout.state import Posting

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


Confidence = Literal["High", "Medium", "Low"]


def cap_confidence(level: Confidence, country_fallback: bool) -> Confidence:
    """Country-wide postings are a proxy, not this market: every insight is at most Low."""
    return "Low" if country_fallback else level
