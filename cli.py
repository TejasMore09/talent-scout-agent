"""Command-line entry point.

Usage:
    uv run python cli.py "Data Analyst, Bangalore"
    uv run python cli.py "Engineer, Texas"          # pauses and asks clarifying questions
    uv run python cli.py "Nurse, Sydney" --country au --currency AUD

A finished brief is saved to runs/<run_id>/brief.json and brief.md (runs/ is gitignored).
"""

import argparse
import asyncio
import json
import sys
import time
from pathlib import Path
from typing import Any

from scout.config import get_settings
from scout.graph import build_graph, default_checkpointer
from scout.log_utils import setup_logging
from scout.service import (
    BriefExport,
    InMemoryRunStore,
    RunEvent,
    ScoutService,
    ServiceError,
)

RUNS_DIR = Path("runs")


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Talent Market Scout Agent")
    parser.add_argument("request", help='Hiring request, e.g. "Data Analyst, Bangalore"')
    parser.add_argument("--country", help="Two-letter Adzuna country code, e.g. in, us, gb")
    parser.add_argument("--currency", help="Currency for pay, e.g. INR, USD")
    parser.add_argument("--review-plan", action="store_true",
                        help="Pause after planning to approve or edit the search plan")
    return parser.parse_args(argv)


def ask(questions: list[str], round_number: int) -> list[str]:
    """Ask each question in the terminal. Empty input or end of input counts as a vague answer."""
    print(f"\nThe agent needs a little more detail (round {round_number}):")
    answers = []
    for number, question in enumerate(questions, start=1):
        print(f"  {number}. {question}")
        try:
            answer = input("     > ")
        except EOFError:
            answer = ""
        answers.append(answer)
    return answers


def read_line(prompt: str) -> str:
    try:
        return input(prompt).strip()
    except EOFError:
        return ""


def review(plan: dict[str, Any]) -> dict[str, Any]:
    """Show the search plan; Enter approves it, or type new titles and/or a new location."""
    print("\nSearch plan (press Enter to keep a line as it is):")
    print(f"  Titles:   {', '.join(plan['titles'])}")
    print(f"  Location: {plan['location'] or '(anywhere)'} ({plan['country']}), "
          f"last {plan['max_days_old']} days, target {plan['target_postings']} postings")
    titles = read_line("  New titles, comma-separated > ")
    location = read_line("  New location > ")
    if not titles and not location:
        return {"action": "approve"}
    return {"action": "edit", "titles": [t for t in titles.split(",") if t.strip()], "location": location or None}


def print_event(event: RunEvent) -> None:
    if event.type == "progress":
        detail = f" - {event.data['detail']}" if event.data.get("detail") else ""
        print(f"  [ok] {event.data['label']} ({event.data['ms']} ms){detail}")
    elif event.type == "error":
        print(f"  [error] {event.data['code']}: {event.data['message']}")


def print_result(state: dict[str, Any], total_s: float) -> None:
    request, plan = state.get("request") or {}, state.get("plan") or {}
    print("\n=== Result ===")
    print(f"Request: role={request.get('role')!r} location={request.get('location')!r}")
    for item in state.get("qa_log", []):
        print(f"Q: {item['question']}\nA: {item['answer'] or '(no answer)'}")
    for assumption in state.get("assumptions", []):
        print(f"Assumed: {assumption}")
    if plan:
        print(f"Plan: titles={plan['title_variants']} where={plan['location']!r} country={plan['country_code']}")
    for note in state.get("run_notes", []):
        print(f"Note: {note}")
    for entry in state.get("fetch_log", []):
        calls = ", ".join(f"{c['what']} x{c['pages']}" for c in entry["model_calls"]) or "none"
        print(f"Fetch attempt {entry['attempt']}: model searched [{calls}]; "
              f"by code {entry['fetched_by_code'] or 'none'}; available {entry['available']}")
    for posting in state.get("postings", [])[:5]:
        print(f"  - {posting['title']} | {posting['company']} | {posting['location']} | {salary_text(posting)}")
    for error in [*state.get("fetch_errors", []), *state.get("errors", [])]:
        print(f"Error: {error}")
    timings = ", ".join(f"{t['node']}={t['ms']}ms" for t in state.get("timings", []))
    print(f"Timings: {timings}")
    print(f"Total: {total_s:.1f}s")


def salary_text(posting: dict[str, Any]) -> str:
    if posting.get("salary_min") is None and posting.get("salary_max") is None:
        return "no salary"
    label = "predicted" if posting.get("salary_is_predicted") else "disclosed"
    return f"{posting.get('salary_min')}-{posting.get('salary_max')} ({label})"


async def run(request_text: str, country: str | None, currency: str | None, review_plan: bool = False) -> int:
    service = ScoutService(build_graph(default_checkpointer()), InMemoryRunStore())
    start = time.perf_counter()
    record = await service.start_run(request_text, country, currency, review_plan=review_plan)
    print(f"run_id: {record.run_id}")

    while True:
        pause: RunEvent | None = None
        async for event in service.stream_run(record.run_id):
            print_event(event)
            if event.type == "interrupt":
                pause = event
        if pause is None:
            break
        if pause.data.get("kind") == "plan_review":
            await service.resume_run(record.run_id, plan_decision=review(pause.data["plan"]))
        else:
            answers = ask(pause.data["questions"], pause.data["round"])
            await service.resume_run(record.run_id, answers)  # same run_id = same thread_id

    detail = await service.get_run(record.run_id)
    print_result(detail.state, time.perf_counter() - start)
    if detail.state.get("brief") is not None:
        save_brief(record.run_id, await service.export_brief(record.run_id))
    return 0 if detail.run.status == "completed" else 1


def save_brief(run_id: str, export: BriefExport) -> None:
    folder = RUNS_DIR / run_id
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "brief.json").write_text(json.dumps(export.document, indent=2, ensure_ascii=False), encoding="utf-8")
    (folder / "brief.md").write_text(export.markdown, encoding="utf-8")
    print(f"\nBrief saved: {folder / 'brief.md'} and brief.json")


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    if not args.request.strip():
        print('Please give a hiring request, e.g.: python cli.py "Data Analyst, Bangalore"')
        return 2
    setup_logging(get_settings().log_level)
    if hasattr(sys.stdout, "reconfigure"):  # notes contain "→"; don't crash on a cp1252 pipe
        sys.stdout.reconfigure(errors="replace")
    try:
        return asyncio.run(run(args.request, args.country, args.currency, args.review_plan))
    except ServiceError as exc:
        print(f"Error ({exc.code}): {exc.message}")
        return 1
    except KeyboardInterrupt:
        print("\nCancelled.")
        return 130


if __name__ == "__main__":
    sys.exit(main())
