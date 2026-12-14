"""Phase 5 quality fixes: concrete skills, employer concentration, readable pay spread, plain insights,
and one postings funnel for every count."""

from datetime import UTC, datetime, timedelta

import pytest

from scout.analysis import build_stats, filter_skills, funnel_line, is_vague_skill, restates_role, role_words
from scout.nodes.brief import brief_facts, concentration_insight, strip_filler
from scout.nodes.render import render_markdown
from scout.state import Insight, MarketBrief, MarketStats, Outlook, Posting, PostingAnalysis, Recommendations
from scout.validator import allowed_numbers, unsupported_numbers

AS_OF = datetime(2026, 12, 14, 12, 0, tzinfo=UTC)


def posting(pid: str, company: str = "Acme", low: float | None = None, high: float | None = None) -> Posting:
    return Posting(id=pid, title="Software Engineer", company=company, location="Houston, TX",
                   created=AS_OF - timedelta(days=2), description="", salary_min=low, salary_max=high,
                   salary_is_predicted=False, url=f"https://example.com/{pid}")


def item(pid: str, skills: list[str], relevant: bool = True, overseas: bool = False) -> PostingAnalysis:
    return PostingAnalysis(id=pid, relevant=relevant, overseas=overseas, seniority_level="mid", skills=skills)


def stats_for(postings: list[Posting], analysis: list[PostingAnalysis], fetched: int | None = None,
              unique: int | None = None) -> MarketStats:
    return build_stats(postings, "us", None, AS_OF, 1, False, fetched or len(postings),
                       {a.id: a for a in analysis}, None, postings_unique=unique)


# --- 1. Concrete skills only ---------------------------------------------------------------------


@pytest.mark.parametrize(("titles", "dropped", "kept"), [
    (["Data Analyst", "Business Analyst"],
     ["Data Analytics", "Analytics", "Data Analysis", "Business Analysis"],
     ["SQL", "Power BI", "Python", "Excel", "Tableau", "Statistics", "Data Visualization"]),
    (["Software Engineer", "Software Developer"],
     ["Software Development", "Software Engineering", "Programming"],
     ["Python", "Java", "AWS", "Machine Learning", "Elasticsearch", "Kubernetes"]),
    (["Underwater Welder", "Welder"],
     ["Welding", "Underwater Welding"],
     ["TIG welding", "MIG welding", "Commercial Diving", "Blueprint reading"]),
])
def test_role_restating_and_vague_skills_are_dropped(titles: list[str], dropped: list[str], kept: list[str]) -> None:
    words = role_words(titles)
    for skill in dropped:
        assert restates_role(skill, words) or is_vague_skill(skill), skill
    for skill in kept:
        assert not restates_role(skill, words) and not is_vague_skill(skill), skill


@pytest.mark.parametrize("skill", ["AI", "Reporting", "Communication", "Problem solving", "Cloud", "Leadership"])
def test_vague_skills_are_dropped(skill: str) -> None:
    assert is_vague_skill(skill)


def test_short_role_words_do_not_swallow_tools() -> None:
    # "data" must not match "Databricks" or "Database design": only same-stem words of 6+ letters match.
    words = role_words(["Data Analyst"])
    assert not restates_role("Databricks", words)
    assert not restates_role("Database design", words)


def test_filter_skills_reports_what_it_dropped() -> None:
    analyses = [item("a", ["SQL", "Data Analytics", "AI"]), item("b", ["Data Analytics", "Power BI"])]
    kept, dropped = filter_skills(analyses, ["Data Analyst"])
    assert [a.skills for a in kept] == [["SQL"], ["Power BI"]]
    assert dropped == ["Data Analytics", "AI"]   # most common first


# --- 2. Employer concentration -------------------------------------------------------------------


def elastic_market() -> tuple[list[Posting], list[PostingAnalysis]]:
    """Elastic posts 12 of 40 ads, all asking for Elasticsearch; Python is asked for by 8 employers."""
    postings = [posting(f"e{i}", company="Elastic") for i in range(12)]
    postings += [posting(f"o{i}", company=f"Co {i % 14}") for i in range(28)]
    analysis = [item(f"e{i}", ["Elasticsearch"]) for i in range(12)]
    analysis += [item(f"o{i}", ["Python"] if i < 8 else ["Go"]) for i in range(28)]
    return postings, analysis


def test_skills_rank_by_distinct_employers_not_postings() -> None:
    stats = stats_for(*elastic_market())
    by_name = {s.skill: s for s in stats.skills}
    assert stats.skills[0].skill == "Go"           # 14 employers (some repeat), more than Python's 8
    assert by_name["Elasticsearch"].count == 12 and by_name["Elasticsearch"].employers == 1
    assert stats.skills[-1].skill == "Elasticsearch"
    index = [s.skill for s in stats.skills].index("Elasticsearch")
    assert stats.evidence[f"skills.{index}.employers"] == [f"e{i}" for i in range(12)]


def test_skill_fact_reads_postings_and_employers_and_is_low_confidence_for_one_employer() -> None:
    stats = stats_for(*elastic_market())
    facts = {f.key: f for f in brief_facts(stats, "United States")}
    index = [s.skill for s in stats.skills].index("Elasticsearch")
    fact = facts[f"skills.{index}.count"]
    assert "12 postings" in fact.text and "from 1 employer" in fact.text
    assert fact.confidence == "Low"


def test_one_employer_over_20_percent_is_flagged_in_stats_insight_and_notes() -> None:
    stats = stats_for(*elastic_market())
    conc = stats.employer_concentration
    assert conc is not None and conc.name == "Elastic" and conc.count == 12 and conc.share == 0.3
    insight = concentration_insight(stats)
    assert insight is not None
    assert insight.finding == "Elastic posted 12 of 40 relevant postings (30%), so counts lean on one employer"
    assert insight.evidence_keys == ["employer_concentration.share"]
    assert not unsupported_numbers(insight.finding, allowed_numbers(stats, []))


def test_exactly_20_percent_is_not_flagged() -> None:
    postings = [posting(f"a{i}", company="Acme") for i in range(4)]
    postings += [posting(f"b{i}", company=f"Co {i}") for i in range(16)]
    stats = stats_for(postings, [item(p.id, ["SQL"]) for p in postings])
    assert stats.employer_concentration is None


# --- 3. Readable spread and plain insights --------------------------------------------------------


def paid_market() -> MarketStats:
    postings = [posting(f"p{i}", company=f"Co {i}", low=100_000 + i * 2_000, high=120_000 + i * 2_000)
                for i in range(30)]
    return stats_for(postings, [item(p.id, ["Python"]) for p in postings])


def test_pay_spread_reads_as_a_ratio_and_passes_the_validator() -> None:
    stats = paid_market()
    assert stats.pay.spread is not None
    spread = f"P75 is {stats.pay.spread:.2f}x P25"
    assert spread in stats.outlook.basis
    assert "pay spread 1." not in stats.outlook.basis
    facts = [f.text for f in brief_facts(stats, "United States")]
    assert any(spread in text for text in facts)
    assert not unsupported_numbers(f"Pay is tight: {spread}.", allowed_numbers(stats, facts))
    assert unsupported_numbers("P75 is 1.90x P25.", allowed_numbers(stats, facts))


@pytest.mark.parametrize(("text", "expected"), [
    ("Evidence is limited, but SQL leads demand.", "SQL leads demand."),
    ("Python appears in 12 postings, though evidence is limited.", "Python appears in 12 postings."),
    ("Based on limited evidence, pay sits near INR 15 lakh.", "Pay sits near INR 15 lakh."),
    ("Limited evidence suggests pay is wide.", "Pay is wide."),
    ("SQL leads demand.", "SQL leads demand."),
    ("Data is limited to 7 postings.", "Data is limited to 7 postings."),   # a real finding, not filler
])
def test_hedging_filler_is_removed(text: str, expected: str) -> None:
    assert strip_filler(text) == expected


# --- 4. One funnel ---------------------------------------------------------------------------------


def test_one_funnel_feeds_notes_markdown_and_facts() -> None:
    postings = [posting(f"p{i}", company=f"Co {i}") for i in range(74)]
    analysis = [item(f"p{i}", ["SQL"], relevant=i < 51) for i in range(74)]
    stats = stats_for(postings, analysis, fetched=101, unique=92)
    funnel = stats.funnel
    assert funnel is not None
    assert (funnel.fetched, funnel.unique, funnel.after_title_filter, funnel.analysed, funnel.relevant,
            funnel.excluded_overseas, funnel.excluded_not_relevant) == (101, 92, 74, 74, 51, 0, 23)
    assert funnel.relevant == stats.postings_relevant
    assert funnel.after_title_filter == funnel.relevant + funnel.excluded_overseas + funnel.excluded_not_relevant

    line = funnel_line(funnel)
    assert line == ("101 fetched → 92 unique → 74 after title filter → 74 analysed → 51 relevant "
                    "(excluded: 0 overseas, 23 not relevant)")
    first_fact = brief_facts(stats, "United States")[0]
    assert first_fact.key == "postings_relevant"
    assert "Of 101 postings fetched, 74 passed the title filter and 51 were relevant" in first_fact.text

    brief = MarketBrief(role="Data Analyst", location="Bangalore", summary="Summary.",
                        insights=[Insight(finding="Finding.", evidence_keys=["postings_relevant"])],
                        recommendations=Recommendations(job_title="x", salary_band="x", lead_skills=[]),
                        hiring_outlook=Outlook(rating="Competitive", reason="r"))
    markdown = render_markdown(brief, stats, postings, [f"p{i}" for i in range(51)])
    assert markdown.count(line) == 2                  # key numbers table and run notes
    assert "of 101 fetched" not in markdown and "51 of 74" not in markdown
