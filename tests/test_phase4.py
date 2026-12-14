"""Phase 4: Send batches, merge, skills/seniority/recommendations, the brief, the validator, render."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from pydantic import BaseModel

from scout import llm, tools
from scout.analysis import (
    build_stats,
    level_for_word,
    merge_skill_aliases,
    normalise_title,
    round_band,
    seniority_from_title,
)
from scout.config import get_settings
from scout.graph import build_graph, default_checkpointer
from scout.nodes.analyse import (
    analyse_batch,
    fan_out_batches,
    make_batches,
    match_answers,
)
from scout.nodes.brief import (
    brief_facts,
    ground_insight,
    recency_text,
    seniority_insight,
    validate_brief,
)
from scout.nodes.render import render_markdown
from scout.service import BriefNotReady, InMemoryRunStore, ScoutService
from scout.state import (
    BatchAnalysis,
    ClarityCheck,
    HiringRequest,
    Insight,
    MarketBrief,
    MarketStats,
    Outlook,
    Posting,
    PostingAnalysis,
    RecencyStats,
    Recommendations,
    SearchPlan,
)
from scout.validator import find_numbers, unsupported_numbers
from tests.fakes import (
    ScriptedLLM,
    analyse_all,
    batch_ids,
    fake_search,
    scripted_tool_llm,
)

AS_OF = datetime(2026, 12, 14, 12, 0, tzinfo=UTC)


def posting(pid: str, title: str = "Data Analyst", company: str = "Acme", low: float | None = None,
            high: float | None = None) -> Posting:
    return Posting(id=pid, title=title, company=company, location="Bangalore", created=AS_OF - timedelta(days=2),
                   description="", salary_min=low, salary_max=high, salary_is_predicted=False,
                   url=f"https://example.com/{pid}")


def item(pid: str, relevant: bool = True, overseas: bool = False, level: Any = "mid",
         skills: list[str] | None = None) -> PostingAnalysis:
    return PostingAnalysis(id=pid, relevant=relevant, overseas=overseas, seniority_level=level, skills=skills or [])


def stats_for(postings: list[Posting], analysis: list[PostingAnalysis] | None = None, seniority: str | None = None,
              attempt: int = 1, fallback: bool = False) -> MarketStats:
    lookup = {a.id: a for a in analysis} if analysis is not None else None
    return build_stats(postings, "in", None, AS_OF, attempt, fallback, len(postings), lookup, seniority)


@pytest.fixture
def settings_env(monkeypatch: pytest.MonkeyPatch) -> Iterator[Any]:
    """Set env vars for get_settings() (cached) and restore the cache afterwards."""
    def apply(**values: str) -> None:
        for key, value in values.items():
            monkeypatch.setenv(key, value)
        get_settings.cache_clear()
    yield apply
    get_settings.cache_clear()


# --- Fan-out and batches -------------------------------------------------------------------


def test_batches_are_balanced_and_capped() -> None:
    sizes = [len(b) for b in make_batches([posting(str(i)) for i in range(61)], 25)]
    assert sizes == [21, 20, 20]
    assert [len(b) for b in make_batches([posting(str(i)) for i in range(50)], 25)] == [25, 25]
    assert make_batches([], 25) == []


def test_fan_out_sends_one_batch_per_slice(settings_env: Any) -> None:
    settings_env(BATCH_SIZE="10", MAX_LLM_CONCURRENCY="1")
    postings = [posting(str(i)) for i in range(25)]
    plan = SearchPlan(title_variants=["Data Analyst"], location="Bangalore", country_code="in")
    sends = fan_out_batches({"postings": postings, "plan": plan, "request": HiringRequest(role="Data Analyst"),
                             "fetch_log": []})
    assert isinstance(sends, list) and len(sends) == 3
    assert [s.arg["index"] for s in sends] == [1, 2, 3] and {s.arg["count"] for s in sends} == {3}
    assert [p.id for s in sends for p in s.arg["postings"]] == [p.id for p in postings]
    assert sends[0].arg["country_code"] == "in" and sends[0].arg["role"] == "Data Analyst"


@pytest.mark.parametrize(("total", "slots", "sizes"), [
    (74, 4, [19, 19, 18, 18]),      # one wave: 4 batches of ~19, not 3 of 25 (the slowest batch sets the pace)
    (101, 4, [13] * 5 + [12] * 3),  # 5 batches of <= 25 need 2 waves anyway: fill both
    (21, 4, [6, 5, 5, 5]),
    (12, 4, [4, 4, 4]),             # never below MIN_BATCH-sized batches just to fill slots
    (61, 1, [21, 20, 20]),          # one slot: only the size cap applies
])
def test_batches_fill_every_concurrency_slot(total: int, slots: int, sizes: list[int]) -> None:
    batches = make_batches([posting(str(i)) for i in range(total)], 25, slots)
    assert [len(b) for b in batches] == sizes


def test_missing_and_unknown_ids_in_llm_answer() -> None:
    postings = [posting("a"), posting("b", title="Senior Data Analyst")]
    answer = BatchAnalysis(postings=[item("[a]", skills=["SQL"]), item("zzz")])
    a, b = match_answers(postings, answer)
    assert (a.id, a.source, a.skills) == ("a", "llm", ["SQL"])
    assert (b.source, b.relevant, b.overseas, b.seniority_level, b.skills) == ("code", True, False, "senior", [])


def test_batch_llm_failure_falls_back_and_logs(monkeypatch: pytest.MonkeyPatch) -> None:
    async def no_llm(*_: Any, **__: Any) -> None:
        return None

    monkeypatch.setattr(llm, "structured_call", no_llm)
    update = asyncio.run(analyse_batch({"postings": [posting("a"), posting("b")], "index": 2, "count": 3,
                                        "role": "Data Analyst", "titles_searched": ["Data Analyst"],
                                        "country_code": "in"}))
    [result] = update["batch_results"]
    assert result.analysed_by_llm == 0 and all(p.source == "code" and p.relevant for p in result.postings)
    assert update["errors"][0].startswith("analyse_batch 2/3: LLM gave no answer")
    assert update["run_notes"][0].startswith("Batch 2/3: 2 postings → 2 relevant, 0 overseas")
    assert update["timings"][0]["node"] == "analyse_batch_2"


def test_service_caps_parallel_batches(monkeypatch: pytest.MonkeyPatch, settings_env: Any) -> None:
    settings_env(BATCH_SIZE="5", MAX_LLM_CONCURRENCY="2")
    scripted = ScriptedLLM([ClarityCheck(is_clear=True)],
                           SearchPlan(title_variants=["Data Analyst", "BI Analyst"], location="Bangalore",
                                      country_code="in"),
                           HiringRequest(role="Data Analyst", location="Bangalore"))
    running, peak = 0, 0

    async def structured_call(schema: type[BaseModel], system: str, user: str, fast: bool = False
                              ) -> BaseModel | None:
        nonlocal running, peak
        if schema is not BatchAnalysis:
            return await scripted(schema, system, user)
        running += 1
        peak = max(peak, running)
        await asyncio.sleep(0.02)
        running -= 1
        return analyse_all(user)

    monkeypatch.setattr(llm, "structured_call", structured_call)
    monkeypatch.setattr(llm, "tool_call", scripted_tool_llm())
    monkeypatch.setattr(tools, "search_jobs_impl", fake_search())
    service = ScoutService(build_graph(default_checkpointer()), InMemoryRunStore())
    assert service._config("x")["max_concurrency"] == 2

    async def scenario() -> dict[str, Any]:
        record = await service.start_run("Data Analyst, Bangalore")
        [_ async for _ in service.stream_run(record.run_id)]
        return (await service.get_run(record.run_id)).state

    state = asyncio.run(scenario())
    assert len(state["batch_results"]) == 10        # 50 kept postings / 5 per batch
    assert peak == 2                                # never more than MAX_LLM_CONCURRENCY at once
    assert len(state["relevant_ids"]) == 50


# --- Merge, relevance, skills ------------------------------------------------------------------


def test_alias_merge_counts_each_skill_once_per_posting() -> None:
    merged = merge_skill_aliases([
        item("a", skills=["MS Excel", "excel", "PowerBI", "sql"]),
        item("b", skills=["Microsoft Excel", "Power BI", "SQL", "Tableau "]),
        item("c", skills=["k8s", "Kubernetes", "react.js"]),
    ])
    assert merged[0].skills == ["Excel", "Power BI", "SQL"]
    assert merged[1].skills == ["Excel", "Power BI", "SQL", "Tableau"]
    assert merged[2].skills == ["Kubernetes", "React"]
    stats = stats_for([posting(p) for p in "abc"], merged)
    assert [(s.skill, s.count) for s in stats.skills[:3]] == [("Excel", 2), ("Power BI", 2), ("SQL", 2)]
    assert stats.evidence["skills.0.count"] == ["a", "b"] and stats.postings_with_skills == 3


def test_overseas_and_unrelated_postings_are_excluded_from_all_stats() -> None:
    postings = [posting("in1", low=900_000, high=900_000), posting("in2", low=1_100_000, high=1_100_000),
                posting("dubai", company="Gulf Co", low=4_000_000, high=4_000_000),
                posting("civil", company="Builder", low=300_000, high=300_000)]
    analysis = [item("in1"), item("in2"), item("dubai", overseas=True), item("civil", relevant=False)]
    stats = stats_for(postings, analysis)
    assert stats.postings_relevant == 2 and stats.distinct_employers == 1
    assert (stats.excluded_overseas, stats.excluded_not_relevant) == (1, 1)
    assert stats.pay.used_count == 2 and stats.pay.median == 1_000_000
    assert stats.evidence["excluded_overseas"] == ["dubai"]


def test_zero_relevant_postings_gives_empty_stats_not_all_postings() -> None:
    stats = stats_for([posting("a"), posting("b")], [item("a", relevant=False), item("b", overseas=True)])
    assert stats.postings_relevant == 0 and stats.pay.median is None and stats.skills == []
    assert stats.recommendation is not None and stats.recommendation.job_title is None


# --- Seniority ------------------------------------------------------------------------------------


def test_seniority_words_map_to_levels() -> None:
    assert [level_for_word(w) for w in ("fresher", "entry level", "Senior", "lead", "intern", "mid", "rockstar")] == [
        "junior", "junior", "senior", "senior", "intern", "mid", None]
    assert seniority_from_title("Sr. Data Analyst") == "senior"
    assert seniority_from_title("Data Analyst Intern") == "intern"
    assert seniority_from_title("Data Analyst") == "unknown"


def test_seniority_share_and_code_written_insight() -> None:
    postings = [posting(str(i)) for i in range(25)]
    analysis = [item(str(i), level="junior" if i < 3 else "mid") for i in range(25)]
    stats = stats_for(postings, analysis, seniority="fresher")
    sen = stats.seniority
    assert sen is not None and (sen.level, sen.matched, sen.share_requested) == ("junior", 3, 0.12)
    assert stats.evidence["seniority.share_requested"] == ["0", "1", "2"]
    insight = seniority_insight(stats)
    assert insight is not None
    assert insight.finding == ("Only 12% of relevant postings (3 of 25) target junior-level candidates "
                               "('fresher' requested)")
    assert insight.evidence_keys == ["seniority.share_requested"] and insight.postings_behind == 3
    assert stats_for(postings, analysis).seniority is None          # no seniority asked, no stat


# --- Recommendations ------------------------------------------------------------------------------


def test_title_normalisation() -> None:
    assert normalise_title("Sr. Data Analyst II - Bangalore") == "Data Analyst"
    assert normalise_title("Data Analyst (Hybrid)") == "Data Analyst"
    assert normalise_title("Junior Data Analyst | Fintech") == "Data Analyst"


def test_most_common_title_and_salary_bands() -> None:
    postings = [posting("1", "Data Analyst - Pune"), posting("2", "Senior Data Analyst"),
                posting("3", "Business Analyst"), posting("4", "Business Analyst"), posting("5", "Data Analyst")]
    rec = stats_for(postings).recommendation
    assert rec is not None and (rec.job_title, rec.job_title_count) == ("Data Analyst", 3)
    assert round_band(1_362_500, 1_687_500, "INR")[2] == "INR 13.6–16.9 lakh per year"
    assert round_band(93_244, 142_325, "USD")[2] == "USD 95k–140k per year"
    assert round_band(41_400, 62_600, "GBP")[2] == "GBP 41k–63k per year"


def test_band_low_confidence_no_pay_and_few_skills() -> None:
    paid = stats_for([posting("a", low=1_000_000, high=1_200_000), posting("b", low=1_400_000, high=1_400_000)],
                     [item("a", skills=["SQL", "Excel"]), item("b", skills=["SQL"])])
    assert paid.recommendation is not None
    # midpoints 1,100,000 and 1,400,000: P25 1,175,000 and P75 1,325,000 (inclusive quartiles)
    assert paid.recommendation.salary_band == "INR 11.8–13.2 lakh per year (low confidence: 2 postings)"
    assert paid.recommendation.lead_skills == ["SQL"]                  # Excel seen once: not a lead skill
    unpaid = stats_for([posting("a")])
    assert unpaid.recommendation is not None and unpaid.recommendation.salary_band is None


# --- Brief: code-owned fields ------------------------------------------------------------------------


def big_stats(**kwargs: Any) -> MarketStats:
    postings = [posting(f"p{i}", company=f"Co {i % 12}", low=1_000_000 + i * 10_000, high=1_200_000 + i * 10_000)
                for i in range(40)]
    analysis = [item(f"p{i}", skills=["SQL"] + (["Python"] if i < 4 else [])) for i in range(40)]
    return stats_for(postings, analysis, **kwargs)


def test_insight_confidence_is_the_lowest_of_its_facts_and_behind_is_the_union() -> None:
    stats = big_stats()
    facts = {f.key: f for f in brief_facts(stats, "India")}
    assert facts["pay.median"].confidence == "High" and facts["skills.1.count"].confidence == "Low"  # Python: 4
    grounded = ground_insight(Insight(finding="x", evidence_keys=["pay.median", "[skills.1.count]", "made.up"]),
                              stats, facts)
    assert grounded is not None
    assert grounded.evidence_keys == ["pay.median", "skills.1.count"]
    assert grounded.confidence == "Low"
    assert grounded.postings_behind == 40
    assert ground_insight(Insight(finding="x", evidence_keys=["made.up"]), stats, facts) is None


def test_country_fallback_caps_every_fact() -> None:
    stats = big_stats(attempt=3, fallback=True)
    assert {f.confidence for f in brief_facts(stats, "India")} == {"Low"}


# --- Validator ---------------------------------------------------------------------------------------


def test_number_formats_and_units() -> None:
    found = {n.text: (n.value, n.tolerance) for n in find_numbers(
        "Median INR 14,50,000 (14.5 lakh), USD 128k or 1.45M; 35% posted; 11.0–16.0 lakh band.")}
    assert found["14,50,000"] == (1_450_000, 0.5)
    assert found["14.5 lakh"] == pytest.approx((1_450_000, 5_000))
    assert found["128k"] == (128_000, 500)
    assert found["1.45M"] == pytest.approx((1_450_000, 5_000))
    assert found["35%"] == pytest.approx((0.35, 0.005))
    assert found["11.0"] == pytest.approx((1_100_000, 5_000))      # range inherits "lakh"


def test_ignored_numbers() -> None:
    text = "P25 to P75, the 25th percentile, 4/7 points, last 7 days, 30-day window, top 5 employers, in 2026."
    assert [n.text for n in find_numbers(text)] == ["4"]


def test_tolerance_edges() -> None:
    allowed = [0.3538, 1_450_000.0, 47.0]
    assert unsupported_numbers("35% of 47 postings", allowed) == []
    assert unsupported_numbers("36% of postings", allowed) == ["36%"]
    assert unsupported_numbers("14.5 lakh", allowed) == []
    assert unsupported_numbers("14.6 lakh", allowed) == ["14.6 lakh"]
    assert unsupported_numbers("about 1.5 million", allowed) == []       # 1.5M +- 50k covers 1,450,000
    assert unsupported_numbers("about 1,500,000", allowed) == ["1,500,000"]


def draft(summary: str, findings: list[tuple[str, list[str]]],
          reason: str = "Competitive on 4/7 points") -> MarketBrief:
    return MarketBrief(
        summary=summary, insights=[Insight(finding=f, evidence_keys=k) for f, k in findings],
        recommendations=Recommendations(job_title="x", salary_band="x", lead_skills=[]),
        hiring_outlook=Outlook(rating="Competitive", reason=reason),
    )


def test_failing_sentence_is_regenerated_once_then_dropped(monkeypatch: pytest.MonkeyPatch) -> None:
    stats = big_stats()
    facts = brief_facts(stats, "India")
    scripted = ScriptedLLM([ClarityCheck(is_clear=True)], SearchPlan(title_variants=["x"], location="x",
                           country_code="in"), HiringRequest(),
                           fixes=["There are 40 relevant postings.", "Still 999 postings."])
    monkeypatch.setattr(llm, "structured_call", scripted)
    brief = draft("There are 41 relevant postings. Hiring is active.",
                  [("Pay is about 999 lakh.", ["pay.median"]), ("40 relevant postings.", ["postings_relevant"])])
    log: list[str] = []
    checked = asyncio.run(validate_brief(brief, stats, facts, log))
    assert checked.summary == "There are 40 relevant postings. Hiring is active."      # regenerated
    assert [i.finding for i in checked.insights] == ["40 relevant postings."]           # 999 lakh dropped
    assert any("regenerated" in line for line in log)
    assert any("dropped" in line and "999 lakh" in line for line in log)
    assert scripted.calls.count("SentenceFix") == 2                                   # once per failing sentence


def test_outlook_reason_falls_back_to_basis_when_unsupported(monkeypatch: pytest.MonkeyPatch) -> None:
    async def no_llm(*_: Any, **__: Any) -> None:
        return None

    monkeypatch.setattr(llm, "structured_call", no_llm)
    stats = big_stats()
    checked = asyncio.run(validate_brief(draft("Hiring is active.", [], reason="Rated on 9 signals"),
                                         stats, brief_facts(stats, "India"), []))
    assert checked.hiring_outlook.reason == stats.outlook.basis


# --- LLM retry / fallback ------------------------------------------------------------------------------


def test_structured_call_retries_then_uses_fallback_model(monkeypatch: pytest.MonkeyPatch, settings_env: Any) -> None:
    settings_env(LLM_MODEL="main-model", LLM_FALLBACK_MODEL="backup-model")
    tried: list[str] = []

    async def once(model: str, schema: type[BaseModel], system: str, user: str, fast: bool = False) -> BaseModel:
        tried.append(model)
        if model == "main-model":
            raise ValueError("malformed output")
        return Outlook(rating="Competitive", reason="ok")

    monkeypatch.setattr(llm, "structured_once", once)
    result = asyncio.run(llm.structured_call(Outlook, "s", "u"))
    assert tried == ["main-model", "main-model", "backup-model"]
    assert isinstance(result, Outlook)


# --- End to end ---------------------------------------------------------------------------------------


def welder_batch(user: str) -> BatchAnalysis:
    """Every third posting is an overseas job, every fifth another trade; 2 in 10 target juniors."""
    return BatchAnalysis(postings=[
        PostingAnalysis(id=pid, relevant=n % 5 != 4, overseas=n % 3 == 0,
                        seniority_level="junior" if n % 10 < 2 else "mid", skills=["TIG", "mig welding"])
        for pid in batch_ids(user)
        for n in [int(pid.rsplit("-", 1)[1])]   # keyed on the posting, so batching cannot change the counts
    ])


def test_end_to_end_brief_with_overseas_exclusion_and_seniority(monkeypatch: pytest.MonkeyPatch) -> None:
    plan = SearchPlan(title_variants=["Welder"], location="Mumbai", country_code="in", seniority="fresher")
    llm_brief = MarketBrief(
        summary="Welder demand is steady.",
        insights=[Insight(finding="TIG welding is the most requested skill.", evidence_keys=["skills.0.count"]),
                  Insight(finding="Many employers are hiring.", evidence_keys=["nonexistent"])],
        recommendations=Recommendations(job_title="LLM title", salary_band="LLM band", lead_skills=["LLM"]),
        hiring_outlook=Outlook(rating="Favourable", reason="Plenty of jobs."),
    )
    scripted = ScriptedLLM([ClarityCheck(is_clear=True)], plan, HiringRequest(role="Welder", location="Mumbai"),
                           batch=welder_batch, brief=llm_brief)
    monkeypatch.setattr(llm, "structured_call", scripted)
    monkeypatch.setattr(llm, "tool_call", scripted_tool_llm())
    monkeypatch.setattr(tools, "search_jobs_impl", fake_search(per_page=30))
    service = ScoutService(build_graph(default_checkpointer()), InMemoryRunStore())

    async def scenario() -> None:
        record = await service.start_run("Fresher welder, Mumbai")
        with pytest.raises(BriefNotReady):
            await service.export_brief(record.run_id)
        events = [e async for e in service.stream_run(record.run_id)]
        assert [e.type for e in events][-2:] == ["brief", "done"]
        state = (await service.get_run(record.run_id)).state
        stats, brief = state["stats"], state["brief"]

        assert stats["excluded_overseas"] == 10 and stats["excluded_not_relevant"] == 4
        assert stats["postings_relevant"] == 16 == len(state["relevant_ids"])
        assert "Relevance: 30 analysed → 16 relevant. Excluded 10 overseas postings" in " ".join(state["run_notes"])
        assert [s["skill"] for s in stats["skills"]] == ["MIG welding", "TIG welding"]

        assert brief["recommendations"]["job_title"] == "Welder"                        # code, not the LLM
        assert brief["recommendations"]["lead_skills"] == ["MIG welding", "TIG welding"]
        assert brief["hiring_outlook"]["rating"] == stats["outlook"]["rating"]          # code, not "Favourable"
        findings = [i["finding"] for i in brief["insights"]]
        assert "Many employers are hiring." not in findings                             # cited no real fact
        assert findings[-1].endswith("target junior-level candidates ('fresher' requested)")
        assert brief["insights"][0]["evidence_keys"] == ["skills.0.count"]
        assert brief["run_notes"]["postings_relevant"] == 16
        assert "write_brief" in brief["run_notes"]["timings_ms"]

        export = await service.export_brief(record.run_id)
        assert export.document["brief"]["role"] == "Welder" and export.document["stats"]["postings_relevant"] == 16
        assert export.markdown.startswith("# Talent market brief: Welder in Mumbai")

    asyncio.run(scenario())


def test_markdown_has_every_section() -> None:
    stats = big_stats()
    brief = draft("Summary.", [("Finding.", ["pay.median"])])
    markdown = render_markdown(brief.model_copy(update={"role": "Data Analyst", "location": "Bangalore"}), stats,
                               [posting("p0")], ["p0"])
    for heading in ("# Talent market brief: Data Analyst in Bangalore", "## Hiring outlook", "## Insights",
                    "## Recommendations", "## Key numbers", "## Top skills", "## Top employers",
                    "## Evidence sample", "## Run notes"):
        assert heading in markdown
    assert "candidate supply is not measured" in markdown


def test_skill_display_names_prefer_capitals() -> None:
    merged = merge_skill_aliases([item("a", skills=["reporting"]), item("b", skills=["Reporting"]),
                                  item("c", skills=["data governance"])])
    assert [m.skills for m in merged] == [["Reporting"], ["Reporting"], ["Data governance"]]


def test_batches_judge_the_clarified_role_not_the_vague_one() -> None:
    plan = SearchPlan(title_variants=["Software Engineer"], location="Houston", country_code="us")
    log = [{"titles": ["Software Engineer"]}, {"titles": ["Developer", "Software Engineer"]}]
    sends = fan_out_batches({"postings": [posting("a")], "plan": plan, "request": HiringRequest(role="Engineer"),
                             "fetch_log": log})
    assert isinstance(sends, list) and sends[0].arg["role"] == "Software Engineer"
    assert sends[0].arg["titles_searched"] == ["Software Engineer", "Developer"]     # broadened titles count

def test_brief_names_the_first_searched_place_and_the_proxy() -> None:
    from scout.nodes.brief import place

    plan = SearchPlan(title_variants=["Welder"], location="Himachal Pradesh", country_code="in")
    state: Any = {"plan": plan, "request": HiringRequest(role="Underwater Welder", location="Shimla"),
                  "fetch_log": [{"location": "Shimla"}, {"location": "Himachal Pradesh"}], "country_fallback": True}
    assert place(state) == ("Welder", "Shimla (India-wide postings used as a proxy)", "India")


def test_one_postings_salary_is_not_an_allowed_brief_number() -> None:
    from scout.validator import allowed_numbers

    stats = big_stats()
    single = stats.pay.by_posting["p7"].annual
    assert single is not None and single not in allowed_numbers(stats, [])


def test_recency_fact_keeps_count_base_and_share_together() -> None:
    rec = RecencyStats(le_7d=41, le_14d=60, le_30d=80, older=4, unknown_date=3, share_7d=41 / 84)
    text = recency_text(rec)
    assert text == "41 of 84 dated postings (49%) were posted in the last 7 days"
    assert unsupported_numbers(text, [41, 84, 41 / 84]) == []    # every number in it is allowed
