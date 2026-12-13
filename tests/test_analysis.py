"""Pure functions in scout.analysis: title cleaning, title filter, dedupe, pay counts, broaden decision."""

import pytest

from scout.analysis import (
    broaden_step,
    cap_confidence,
    core_title,
    country_proxy_note,
    dedupe_postings,
    needs_broaden,
    needs_country_fallback,
    pay_disclosure_counts,
    pay_note,
    required_words,
    strip_seniority_words,
    title_matches,
)
from scout.config import ADZUNA_COUNTRIES, COUNTRY_NAMES
from scout.state import Posting
from tests.fakes import fake_posting


def posting(index: int, **overrides: object) -> Posting:
    return Posting.model_validate(fake_posting(index, **overrides))


# --- strip_seniority_words ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("titles", "expected"),
    [
        (["Remote Junior Software Engineer"], ["Software Engineer"]),
        (["Fresher Software Engineer", "Software Engineer"], ["Software Engineer"]),  # deduped
        (["Entry-Level Data Analyst (Hybrid)"], ["Data Analyst"]),
        (["Entry level Data Analyst", "Sr. Data Analyst II"], ["Data Analyst"]),
        (["Software Engineer - Remote", "Backend Developer"], ["Software Engineer", "Backend Developer"]),
        (["Senior"], []),
    ],
)
def test_strip_seniority_words(titles: list[str], expected: list[str]) -> None:
    assert strip_seniority_words(titles) == expected


def test_core_title_skips_generic_nouns() -> None:
    assert core_title("Underwater Welder") == "Welder"
    assert core_title("Software Engineer") is None
    assert core_title("Welder") is None


# --- title filter ----------------------------------------------------------------------


def test_required_words_keep_distinguishing_words() -> None:
    assert required_words("Data Analyst") == {"data"}
    assert required_words("Software Engineer") == {"software"}
    assert required_words("Senior Machine Learning Engineer") == {"machine", "learning"}
    assert required_words("Engineer") == {"engineer"}  # only generic words: fall back to them


def test_civil_engineer_rejected_for_software_engineer() -> None:
    assert not title_matches("Civil Engineer", ["Software Engineer"])


def test_financial_analyst_rejected_for_data_analyst() -> None:
    assert not title_matches("Financial Analyst", ["Data Analyst"])


def test_sr_data_analyst_ii_accepted() -> None:
    assert title_matches("Sr. Data Analyst II", ["Data Analyst"])


def test_generic_only_variant_accepts_any_title_with_that_noun() -> None:
    assert title_matches("Civil Engineer", ["Engineer"])


def test_matches_any_of_several_variants() -> None:
    variants = ["Software Engineer", "Backend Developer"]
    assert title_matches("Backend Developer (Python)", variants)
    assert title_matches("Software Engineers - Platform", variants)  # plural allowed
    assert not title_matches("Mechanical Engineer", variants)


def test_all_distinguishing_words_are_required() -> None:
    assert title_matches("Machine Learning Engineer", ["Machine Learning Engineer"])
    assert not title_matches("Machine Operator", ["Machine Learning Engineer"])


# --- dedupe ------------------------------------------------------------------------------


def test_dedupe_by_id_then_title_company_location() -> None:
    first = posting(1, title="Data Analyst", company="Acme", location="Bangalore")
    same_id = posting(1, title="Different", company="Other")
    repost = posting(2, title="data analyst", company="ACME", location="Bangalore")  # same ad, new id
    other = posting(3, title="Data Analyst", company="Beta", location="Bangalore")
    assert dedupe_postings([first, same_id, repost, other]) == [first, other]


# --- pay disclosure ----------------------------------------------------------------------


def test_pay_counts_separate_disclosed_estimates_and_none() -> None:
    postings = [
        posting(1),                                                     # disclosed
        posting(2, salary_min=None, salary_max=1_000_000.0),            # disclosed (max only)
        posting(3, salary_is_predicted=True),                           # estimate only
        posting(4, salary_min=None, salary_max=None),                   # no pay
    ]
    counts = pay_disclosure_counts(postings)
    assert counts == {"total": 4, "disclosed": 2, "predicted_only": 1, "no_pay": 1}
    assert pay_note(counts) == "Pay: 2 of 4 postings show pay; 1 more have Adzuna estimates (not used)"


def test_pay_counts_empty() -> None:
    assert pay_disclosure_counts([]) == {"total": 0, "disclosed": 0, "predicted_only": 0, "no_pay": 0}


# --- broaden decision --------------------------------------------------------------------


@pytest.mark.parametrize(
    ("kept", "attempt", "expected"),
    [(12, 1, True), (12, 2, True), (12, 3, False), (20, 1, False), (0, 1, True)],
)
def test_needs_broaden(kept: int, attempt: int, expected: bool) -> None:
    assert needs_broaden(kept, attempt, min_postings=20, max_retries=2) is expected


def test_broaden_order() -> None:
    assert [broaden_step(a) for a in (1, 2)] == ["titles", "location_and_days"]


@pytest.mark.parametrize(
    ("kept", "attempt", "location", "expected"),
    [
        (6, 3, "Himachal Pradesh", True),   # after the location step, still short
        (25, 3, "Himachal Pradesh", False),  # enough locally
        (6, 3, "", False),                   # already country-wide
        (6, 2, "Shimla", False),             # after the titles step: not yet
        (6, 1, "Shimla", False),
    ],
)
def test_needs_country_fallback(kept: int, attempt: int, location: str, expected: bool) -> None:
    assert needs_country_fallback(kept, attempt, 20, location) is expected


def test_country_proxy_note_works_for_any_country() -> None:
    assert country_proxy_note(0, "Shimla", "Himachal Pradesh", "India") == (
        "No postings in Shimla or Himachal Pradesh; brief uses India-wide postings as a proxy for this market"
    )
    assert country_proxy_note(4, "Tromsø Bay", "", "UK").startswith("Only 4 postings in Tromsø Bay; brief uses UK-wide")


def test_every_adzuna_country_has_a_display_name() -> None:
    assert set(COUNTRY_NAMES) == set(ADZUNA_COUNTRIES)


def test_confidence_capped_at_low_with_country_fallback() -> None:
    assert [cap_confidence(c, True) for c in ("High", "Medium", "Low")] == ["Low", "Low", "Low"]
    assert cap_confidence("High", False) == "High"
